import {
  BufferGeometry, Float32BufferAttribute, HalfFloatType, LinearSRGBColorSpace, Mesh, OrthographicCamera, Scene, ShaderMaterial, SRGBColorSpace, UnsignedByteType,
  Vector2, Vector3, WebGLRenderer, WebGLRenderTarget,
} from 'three';
import { hdrToneMapping } from './hdr-color';
import type { GraphicsSettings } from './graphics-settings';
import { createExposureMeter } from './exposure-meter';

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
  const capture = new WebGLRenderTarget(1, 1, { type, colorSpace, depthBuffer, resolveDepthBuffer: false });
  const highlights = new WebGLRenderTarget(1, 1, { type, colorSpace, depthBuffer: false });
  const horizontal = new WebGLRenderTarget(1, 1, { type, colorSpace, depthBuffer: false });
  const glow = new WebGLRenderTarget(1, 1, { type, colorSpace, depthBuffer: false });
  const camera = new OrthographicCamera();
  const scene = new Scene();
  // A single oversized triangle covers the viewport without an internal
  // diagonal, avoiding duplicate fragment quads along that diagonal.
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  geometry.setAttribute('uv', new Float32BufferAttribute([0, 0, 2, 0, 0, 2], 2));
  const materialOptions = { depthTest: false, depthWrite: false, toneMapped: false, vertexShader: fullscreenVertex };
  const emission = { value: new Vector3() };
  const pixel = { value: new Vector2() };
  const captureExposure = { value: 1 };
  let effectiveMode: GraphicsSettings['exposureMode'] = 'auto';
  const postExposure = { value: 1 };
  const visualAdaptation = { value: false };
  const meter = createExposureMeter(renderer, capture.texture, radianceRange, captureExposure, fullscreenVertex, halfFloat);
  const extract = new ShaderMaterial({
    ...materialOptions,
    uniforms: { source: { value: capture.texture }, pixel, radianceRange, emission, postExposure },
    fragmentShader: /* glsl */ `
      uniform sampler2D source;
      uniform vec2 pixel;
      uniform float radianceRange;
      uniform vec3 emission;
      uniform float postExposure;
      varying vec2 screenUv;

      void main() {
        vec3 bright = vec3(0.0);
        vec3 exposedEmission = emission * postExposure;
        float emissionPeak = max(1.0, radianceRange * max(exposedEmission.r, max(exposedEmission.g, exposedEmission.b)));
        exposedEmission *= min(0.40, 5.0 / emissionPeak);
        for (int y = -1; y <= 1; y++) {
          for (int x = -1; x <= 1; x++) {
            vec4 sampleColor = texture2D(source, screenUv + 1.1 * pixel * vec2(float(x), float(y)));
            // Work in the capture's scaled linear units throughout. Only the
            // threshold needs physical radiance; both max operands share the scale.
            sampleColor.rgb *= postExposure;
            float peak = radianceRange * max(sampleColor.r, max(sampleColor.g, sampleColor.b));
            float inversePeak = 1.0 / max(peak, 0.001);
            float fraction = smoothstep(0.88, 1.8, peak) * max(0.0, 1.0 - 0.6 * inversePeak);
            float highlight = min(1.0, 8.0 * inversePeak) * fraction;
            // Keep the depth-tested coverage contribution for distant, subpixel stellar disks.
            bright += max(sampleColor.rgb * highlight, sampleColor.a * exposedEmission);
          }
        }
        gl_FragColor = vec4(bright / 9.0, 1.0);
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
        vec3 light = texture2D(source, screenUv).rgb * 0.227027;
        light += (texture2D(source, screenUv + axis * 1.384615).rgb
          + texture2D(source, screenUv - axis * 1.384615).rgb) * 0.316216;
        light += (texture2D(source, screenUv + axis * 3.230769).rgb
          + texture2D(source, screenUv - axis * 3.230769).rgb) * 0.070270;
        gl_FragColor = vec4(light, 1.0);
      }
    `,
  });
  const composite = new ShaderMaterial({
    ...materialOptions,
    uniforms: {
      source: { value: capture.texture }, glow: { value: glow.texture }, bloomEnabled: { value: true }, radianceRange, postExposure, captureExposure, visualAdaptation,
    },
    fragmentShader: /* glsl */ `
      ${hdrToneMapping}
      uniform sampler2D source;
      uniform sampler2D glow;
      uniform bool bloomEnabled;
      uniform bool visualAdaptation;
      uniform float captureExposure;
      uniform float postExposure;
      uniform float radianceRange;
      varying vec2 screenUv;

      void main() {
        vec3 light = texture2D(source, screenUv).rgb * postExposure;
        if (bloomEnabled) light += 0.15 * texture2D(glow, screenUv).rgb;
        vec3 radiance = max(vec3(0.0), radianceRange * light);
        if (visualAdaptation) {
          // Approximate cone/rod response in the CIE mesopic range
          // (0.005–5 cd/m²). The scene is normalized to ~40,000 cd/m².
          // Adaptation is global; bright local emitters can retain color.
          float sceneLuminance = dot(radiance, vec3(.2126, .7152, .0722)) * 40000.0
            / max(1e-8, captureExposure * postExposure);
          float coneLocal = smoothstep(log2(.005), log2(5.0), log2(max(1e-12, sceneLuminance)));
          float coneAdapted = 1.0 - smoothstep(7.0, 17.0, log2(captureExposure * postExposure));
          float cone = max(coneLocal, coneAdapted);
          float rod = dot(radiance, vec3(.06, .64, .30));
          radiance = mix(vec3(rod), radiance, cone);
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

  function renderPass(material: ShaderMaterial, target: WebGLRenderTarget | null) {
    quad.material = material;
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
  }

  function releaseTargets() {
    meter.releaseTargets();
    for (const target of [capture, highlights, horizontal, glow]) target.dispose();
  }

  return {
    radianceScale,
    get samples() { return capture.samples; },
    get exposureDiagnostics(): { mode: GraphicsSettings['exposureMode']; appliedEV: number; targetEV?: number; status: 'failed' | 'sampling' | 'ready' | 'waiting' | 'fixed'; buffer: string } {
      return {
        mode: effectiveMode, appliedEV: Math.log2(captureExposure.value * postExposure.value),
        targetEV: effectiveMode === 'auto' ? meter.diagnostics.targetEV : undefined,
        status: effectiveMode === 'auto' ? meter.diagnostics.status as 'failed' | 'sampling' | 'ready' | 'waiting' : 'fixed',
        buffer: halfFloat ? 'RGBA16F' : 'RGBA8',
      };
    },
    get annotationScale() { return 1 / (radianceRange.value * postExposure.value); },
    configure(settings: GraphicsSettings, time: number) {
      effectiveMode = settings.exposureMode;
      visualAdaptation.value = effectiveMode === 'auto';
      const ev = meter.advance(settings.exposureMode, time);
      const exposure = 2 ** (settings.exposureMode === 'auto' ? ev : settings.exposureMode === 'manual' ? settings.exposureEV : 0);
      // Pre-expose in both buffer formats to keep faint sky above the
      // quantization floor and bright stellar disks within representable range.
      // The meter divides out the gain before estimating scene luminance.
      captureExposure.value = exposure;
      postExposure.value = 1;
      radianceScale.value = captureExposure.value / radianceRange.value;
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
    begin(width: number, height: number, starEmission?: Vector3, multisample = true) {
      const samples = multisample && width * height <= 1_200_000 ? sampleCount : 0;
      if (capture.samples !== samples) {
        capture.dispose();
        capture.samples = samples;
      }
      capture.setSize(width, height);
      pixel.value.set(1 / width, 1 / height);
      if (starEmission) {
        emission.value.copy(starEmission).multiplyScalar(radianceScale.value);
      }
      else emission.value.set(0, 0, 0);
      const downsample = 4 * renderer.getPixelRatio();
      const blurWidth = Math.max(1, Math.ceil(width / downsample));
      const blurHeight = Math.max(1, Math.ceil(height / downsample));
      for (const target of [highlights, horizontal, glow]) target.setSize(blurWidth, blurHeight);
      renderer.setRenderTarget(capture);
    },
    present(bloomEnabled: boolean, time: number, invalidate: () => void, center?: readonly [number, number]) {
      const adapting = meter.sample(time, invalidate, center);
      composite.uniforms.bloomEnabled.value = bloomEnabled;
      composite.uniforms.glow.value = bloomEnabled ? glow.texture : capture.texture;
      if (bloomEnabled) {
        renderPass(extract, highlights);
        blur.uniforms.source.value = highlights.texture;
        blur.uniforms.axis.value.set(1 / highlights.width, 0);
        renderPass(blur, horizontal);
        blur.uniforms.source.value = horizontal.texture;
        blur.uniforms.axis.value.set(0, 1 / horizontal.height);
        renderPass(blur, glow);
      }
      renderPass(composite, null);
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
