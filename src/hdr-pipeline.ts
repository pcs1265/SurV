import {
  BufferGeometry, Float32BufferAttribute, HalfFloatType, LinearFilter, LinearSRGBColorSpace, Mesh, OrthographicCamera, Scene, ShaderMaterial, SRGBColorSpace, UnsignedByteType,
  Vector2, WebGLRenderer, WebGLRenderTarget,
} from 'three';
import { hdrToneMapping } from './hdr-color';
import type { GraphicsSettings } from './graphics-settings';
import { createExposureMeter } from './exposure-meter';
import { captureExposureEV } from './exposure-model';
import { createPostprocessGraph } from './engine/rendering/graph/postprocess-graph';
import { targetRegistryFor } from './engine/rendering/resources/target-registry';

// Only the display-relevant part of very high radiance participates in
// the approximate glare PSF. The remaining energy stays in the direct image.
// Apply the same smooth shoulder to extraction and subtraction.
const scatterableLight = /* glsl */ `
  vec3 opticalScatter(vec3 light, float exposureScale) {
    light = max(vec3(0.0), light);
    float luminance = dot(light, vec3(.2126, .7152, .0722)) * exposureScale;
    // Scatter mainly highlights; a dim uniform field is unchanged.
    return light * smoothstep(.08, .65, luminance) / (1.0 + luminance / 2.5);
  }
`;

const fullscreenVertex = /* glsl */ `
  varying vec2 screenUv;
  void main() {
    screenUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

export function createHdrPipeline(renderer: WebGLRenderer, { depthBuffer = true, compatibilityMode = false } = {}) {
  const gl = renderer.getContext() as WebGL2RenderingContext;
  const halfFloat = renderer.extensions.has('EXT_color_buffer_float')
    || renderer.extensions.has('EXT_color_buffer_half_float');
  const type = halfFloat ? HalfFloatType : UnsignedByteType;
  const targets = targetRegistryFor(renderer);
  const colorBytes = halfFloat ? 8 : 4;
  // A linear scale keeps ordinary blending valid on devices limited to RGBA8.
  const radianceRange = { value: halfFloat ? 8 : 4 };
  const radianceScale = { value: 1 / radianceRange.value };
  const colorSpace = halfFloat ? LinearSRGBColorSpace : SRGBColorSpace;
  const format = halfFloat ? gl.RGBA16F : gl.SRGB8_ALPHA8;
  let sampleCount = 0;
  if (!compatibilityMode) {
    const colorSamples = gl.getInternalformatParameter(gl.RENDERBUFFER, format, gl.SAMPLES) as Int32Array;
    const depthSamples = gl.getInternalformatParameter(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, gl.SAMPLES) as Int32Array;
    sampleCount = [4, 2].find(samples => colorSamples.includes(samples) && (!depthBuffer || depthSamples.includes(samples))) ?? 0;
  }
  const samplesFor = (width: number, height: number) => width * height <= 1_200_000 ? sampleCount : 0;
  const capture = new WebGLRenderTarget(1, 1, { type, colorSpace, depthBuffer, resolveDepthBuffer: false });
  // Paired Gaussian taps use hardware linear filtering at fractional texel offsets.
  const highlights = new WebGLRenderTarget(1, 1, { type, colorSpace, depthBuffer: false,
    minFilter: LinearFilter, magFilter: LinearFilter });
  const horizontal = new WebGLRenderTarget(1, 1, { type, colorSpace, depthBuffer: false,
    minFilter: LinearFilter, magFilter: LinearFilter });
  // Extraction is dead after the horizontal pass. Reuse its target for
  // the vertical pass; the final glare stays there until the next extraction.
  const glow = highlights;
  const postprocess = createPostprocessGraph();
  let bloomAllocated = false;
  let glowReady = false;
  let glowPostExposure = 1;
  let captureEV: number | undefined;
  const camera = new OrthographicCamera();
  const scene = new Scene();
  // A single oversized triangle covers the viewport without an internal
  // diagonal, avoiding duplicate fragment quads along that diagonal.
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  geometry.setAttribute('uv', new Float32BufferAttribute([0, 0, 2, 0, 0, 2], 2));
  const materialOptions = { depthTest: false, depthWrite: false, toneMapped: false, vertexShader: fullscreenVertex };
  const pixel = { value: new Vector2() };
  const captureExposure = { value: 1 };
  let effectiveMode: GraphicsSettings['exposureMode'] = 'auto';
  const postExposure = { value: 1 };
  const visualAdaptation = { value: false };
  const sceneLuminanceScale = { value: 40000 };
  const coneAdapted = { value: 1 };
  const meter = createExposureMeter(renderer, capture.texture, radianceRange, captureExposure, fullscreenVertex, halfFloat);
  const extract = new ShaderMaterial({
    ...materialOptions,
    uniforms: { source: { value: capture.texture }, pixel, radianceRange, postExposure },
    fragmentShader: /* glsl */ `
      uniform sampler2D source;
      uniform vec2 pixel;
      uniform float radianceRange;
      uniform float postExposure;
      ${scatterableLight}
      varying vec2 screenUv;

      void main() {
        // Filter the scatterable component before averaging; otherwise one
        // saturated subpixel can dominate an entire low-resolution cell.
        vec2 d = 0.25 * pixel;
        float scale = radianceRange * postExposure;
        vec3 light = 0.25 * (
          opticalScatter(texture2D(source, screenUv + vec2(-d.x, -d.y)).rgb, scale) +
          opticalScatter(texture2D(source, screenUv + vec2( d.x, -d.y)).rgb, scale) +
          opticalScatter(texture2D(source, screenUv + vec2(-d.x,  d.y)).rgb, scale) +
          opticalScatter(texture2D(source, screenUv + vec2( d.x,  d.y)).rgb, scale));
        gl_FragColor = vec4(light, 1.0);
      }
    `,
  });
  const blur = new ShaderMaterial({
    ...materialOptions,
    uniforms: { source: { value: highlights.texture }, axis: { value: new Vector2() } },
    fragmentShader: /* glsl */ `
      uniform sampler2D source;
      uniform vec2 axis;
      varying vec2 screenUv;

      void main() {
        // Same contiguous nine-tap Gaussian, using five linear samples.
        // Pair adjacent taps: weight = a+b, offset = i+b/(a+b).
        // Source and destination have identical dimensions, so the
        // interpolation reproduces the original kernel at each texel center.
        vec3 light = texture2D(source, screenUv).rgb * 0.306998819;
        const float nearWeight = 0.228374292 + 0.094011014;
        const float farWeight = 0.021415651 + 0.002699634;
        const float nearOffset = 1.0 + 0.094011014 / nearWeight;
        const float farOffset = 3.0 + 0.002699634 / farWeight;
        light += (texture2D(source, screenUv + axis * nearOffset).rgb
          + texture2D(source, screenUv - axis * nearOffset).rgb) * nearWeight;
        light += (texture2D(source, screenUv + axis * farOffset).rgb
          + texture2D(source, screenUv - axis * farOffset).rgb) * farWeight;
        gl_FragColor = vec4(light, 1.0);
      }
    `,
  });
  const composite = new ShaderMaterial({
    ...materialOptions,
    uniforms: {
      source: { value: capture.texture }, glow: { value: glow.texture }, bloomEnabled: { value: true }, radianceRange, postExposure, sceneLuminanceScale, coneAdapted, visualAdaptation,
    },
    fragmentShader: /* glsl */ `
      ${hdrToneMapping}
      ${scatterableLight}
      uniform sampler2D source;
      uniform sampler2D glow;
      uniform bool bloomEnabled;
      uniform bool visualAdaptation;
      uniform float sceneLuminanceScale;
      uniform float coneAdapted;
      uniform float postExposure;
      uniform float radianceRange;
      varying vec2 screenUv;

      void main() {
        vec3 light = texture2D(source, screenUv).rgb * postExposure;
        // Scatter a small fraction of the image instead of adding energy.
        if (bloomEnabled) light += 0.04 * (texture2D(glow, screenUv).rgb * postExposure
          - opticalScatter(light, radianceRange));
        vec3 radiance = max(vec3(0.0), radianceRange * light);
        if (visualAdaptation) {
          // Approximate cone/rod response in the CIE mesopic range
          // (0.005–5 cd/m²). The scene is normalized to ~40,000 cd/m².
          // Adaptation is global; bright local emitters can retain color.
          float displaySignal = dot(radiance, vec3(.2126, .7152, .0722));
          float sceneLuminance = displaySignal * sceneLuminanceScale;
          float coneLocal = smoothstep(log2(.005), log2(5.0), log2(max(1e-12, sceneLuminance)));
          // This is a screen representation, not a claim of literal rod-only
          // vision. Preserve some hue in resolved visible low-light structure.
          // The response applies equally to all scene radiance.
          float visibleChroma = .58 * smoothstep(.001, .035, displaySignal);
          float cone = max(visibleChroma, max(coneLocal, coneAdapted));
          float rod = dot(radiance, vec3(.06, .64, .30));
          radiance = mix(vec3(rod), radiance, cone);
          // Gentle mesopic visibility lift, continuous and zero-preserving.
          float displayLuminance = dot(radiance, vec3(.2126, .7152, .0722));
          radiance *= 1.0 + 0.12 * (1.0 - coneAdapted) * (1.0 - smoothstep(.003, .04, displayLuminance));
        }
        vec3 display = toneMapRadiance(radiance);
        vec3 outputColor = linearToOutputTexel(vec4(display, 1.0)).rgb;
        // Dither only at the final display quantization, not in scene radiance.
        float noise = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
        gl_FragColor = vec4(clamp(outputColor + (noise - 0.5) / 255.0, 0.0, 1.0), 1.0);
      }
    `,
  });
  const quad = new Mesh(geometry, extract);
  quad.frustumCulled = false;
  scene.add(quad);

  function renderPass(material: ShaderMaterial, target: WebGLRenderTarget | null,
    label = 'display', sampled: readonly WebGLRenderTarget[] = []) {
    quad.material = material;
    const draw = () => {
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
    };
    if (target) targets.write(target,label,colorBytes,draw,sampled);
    else draw();
  }

  function releaseTargets() {
    postprocess.reset();
    glowReady = false;
    captureEV = undefined;
    meter.releaseTargets();
    bloomAllocated = false;
    for (const target of [capture, highlights, horizontal]) targets.release(target);
  }

  return {
    radianceScale,
    get samples() { return capture.samples; },
    get bloomTargetBytes() { return bloomAllocated ? 2 * highlights.width * highlights.height * (halfFloat ? 8 : 4) : 0; },
    get exposureDiagnostics(): { mode: GraphicsSettings['exposureMode']; appliedEV: number; captureEV: number; postEV: number; backend?: 'gpu-histogram' | 'cpu-histogram'; targetEV?: number; status: 'failed' | 'sampling' | 'ready' | 'waiting' | 'fixed'; buffer: string } {
      return {
        mode: effectiveMode, appliedEV: Math.log2(captureExposure.value * postExposure.value),
        captureEV: Math.log2(captureExposure.value), postEV: Math.log2(postExposure.value),
        backend: effectiveMode === 'auto' ? meter.diagnostics.backend : undefined,
        targetEV: effectiveMode === 'auto' ? meter.diagnostics.targetEV : undefined,
        status: effectiveMode === 'auto' ? meter.diagnostics.status as 'failed' | 'sampling' | 'ready' | 'waiting' : 'fixed',
        buffer: halfFloat ? 'RGBA16F' : 'RGBA8',
      };
    },
    configure(settings: GraphicsSettings, time: number, cameraMoving = false, galaxyView = 0) {
      if (effectiveMode !== settings.exposureMode) captureEV = undefined;
      effectiveMode = settings.exposureMode;
      visualAdaptation.value = effectiveMode === 'auto';
      const ev = meter.advance(settings.exposureMode, time, cameraMoving);
      // The exterior atlas uses a longer photographic exposure than the
      // eye-adapted system view. Blend it during the scale flight.
      const displayEV = settings.exposureMode === 'auto' ? ev + 2.6 * galaxyView
        : settings.exposureMode === 'manual' ? settings.exposureEV : 0;
      captureEV = captureExposureEV(displayEV, captureEV, halfFloat && effectiveMode === 'auto');
      captureExposure.value = 2 ** captureEV;
      postExposure.value = 2 ** (displayEV - captureEV);
      radianceScale.value = captureExposure.value / radianceRange.value;
      sceneLuminanceScale.value = 40000 / Math.max(1e-8, captureExposure.value * postExposure.value);
      const t = Math.max(0, Math.min(1, (displayEV - 7) / 10));
      coneAdapted.value = 1 - (1 - galaxyView) * t * t * (3 - 2 * t);
    },
    prepareCaptureShaders(prepare: () => Promise<unknown>) {
      const previous = renderer.getRenderTarget();
      renderer.setRenderTarget(capture);
      try {
        return prepare();
      } finally {
        renderer.setRenderTarget(previous);
      }
    },
    prepareShaders() {
      const previous = renderer.getRenderTarget();
      const material = quad.material;
      try {
        renderer.setRenderTarget(highlights);
        quad.material = extract;
        const extractReady = renderer.compileAsync(scene, camera);
        quad.material = blur;
        const blurReady = renderer.compileAsync(scene, camera);
        renderer.setRenderTarget(null);
        quad.material = composite;
        const compositeReady = renderer.compileAsync(scene, camera);
        return Promise.all([extractReady, blurReady, compositeReady, meter.prepareShaders()]);
      } finally {
        quad.material = material;
        renderer.setRenderTarget(previous);
      }
    },
    samplesFor,
    begin(width: number, height: number, multisample = true) {
      glowReady = false;
      targets.invalidate(capture);
      const samples = multisample ? samplesFor(width, height) : 0;
      if (capture.samples !== samples) {
        targets.release(capture);
        capture.samples = samples;
      }
      capture.setSize(width, height);
      const downsample = Math.max(1, 1.5 * renderer.getPixelRatio());
      const blurWidth = Math.max(1, Math.ceil(width / downsample));
      const blurHeight = Math.max(1, Math.ceil(height / downsample));
      pixel.value.set(1 / blurWidth, 1 / blurHeight);
      if (bloomAllocated) for (const target of [highlights, horizontal]) target.setSize(blurWidth, blurHeight);
      renderer.setRenderTarget(capture);
    },
    present(bloomEnabled: boolean, time: number, invalidate: () => void, center?: readonly [number, number],
      reusedCapture = false, preferCpuHistogram = false) {
      // Capture writes are complete at this boundary (resolve occurs on target switch).
      if (!reusedCapture || targets.version(capture) === undefined)
        targets.publish(capture,'hdr.capture',colorBytes + (depthBuffer ? 4 : 0) + capture.samples * (colorBytes + (depthBuffer ? 4 : 0)));
      let adapting = false;
      composite.uniforms.bloomEnabled.value = bloomEnabled;
      composite.uniforms.glow.value = bloomEnabled ? glow.texture : capture.texture;
      if (!bloomEnabled && bloomAllocated) {
        targets.release(highlights);
        targets.release(horizontal);
        bloomAllocated = false;
        glowReady = false;
      }
      if (bloomEnabled && !bloomAllocated) {
        const downsample = Math.max(1, 1.5 * renderer.getPixelRatio());
        const w = Math.max(1, Math.ceil(capture.width / downsample));
        const h = Math.max(1, Math.ceil(capture.height / downsample));
        pixel.value.set(1 / w, 1 / h);
        highlights.setSize(w, h);
        horizontal.setSize(w, h);
        bloomAllocated = true;
      }
      // The scatter shoulder is nonlinear in displayed brightness. A
      // reused scene does not imply reusable glare when post exposure changes.
      const work = !bloomEnabled ? 'disabled'
        : !reusedCapture || !glowReady || glowPostExposure !== postExposure.value ? 'rebuild' : 'reuse';
      if (work === 'rebuild') glowReady = false;
      try {
        postprocess.execute(work, {
          meter() { adapting = meter.sample(time, invalidate, center, reusedCapture, preferCpuHistogram); },
          extract() { renderPass(extract, highlights,'hdr.highlights',[capture]); },
          horizontal() {
            blur.uniforms.source.value = highlights.texture;
            blur.uniforms.axis.value.set(1 / highlights.width, 0);
            renderPass(blur, horizontal,'hdr.horizontal',[highlights]);
          },
          vertical() {
            blur.uniforms.source.value = horizontal.texture;
            blur.uniforms.axis.value.set(0, 1 / horizontal.height);
            renderPass(blur, glow,'hdr.glow',[horizontal]);
          },
          composite() { renderPass(composite, null); },
        }, reusedCapture);
      } catch (error) {
        glowReady = false;
        throw error;
      }
      if (work === 'rebuild') {
        glowReady = true;
        glowPostExposure = postExposure.value;
      }
      return adapting;
    },
    releaseTargets,
    dispose() {
      releaseTargets();
      meter.dispose();
      geometry.dispose();
      extract.dispose();
      blur.dispose();
      composite.dispose();
    },
  };
}
