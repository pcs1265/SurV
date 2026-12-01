import {
  HalfFloatType, Mesh, OrthographicCamera, PlaneGeometry, Scene, ShaderMaterial, UnsignedByteType,
  Vector2, Vector3, Vector4, WebGLRenderer, WebGLRenderTarget,
} from 'three';

const fullscreenVertex = /* glsl */ `
  varying vec2 screenUv;
  void main() {
    screenUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const kernelRadius = 8;

function glareKernel() {
  const taps: Vector3[] = [];
  let sum = 0;
  for (let y = -kernelRadius; y <= kernelRadius; y++) {
    for (let x = -kernelRadius; x <= kernelRadius; x++) {
      const radius = Math.hypot(x, y);
      if (radius >= kernelRadius) continue;
      const edge = Math.max(0, (radius - 5.5) / (kernelRadius - 5.5));
      const fade = 1 - edge * edge * (3 - 2 * edge);
      const weight = Math.exp(-radius * radius / 18) * fade;
      taps.push(new Vector3(x, y, weight));
      sum += weight;
    }
  }
  for (const tap of taps) tap.z /= sum;
  return taps;
}

export function createStellarBloom(renderer: WebGLRenderer) {
  const gl = renderer.getContext() as WebGL2RenderingContext;
  const halfFloat = renderer.extensions.has('EXT_color_buffer_float');
  const type = halfFloat ? HalfFloatType : UnsignedByteType;
  const colorFormat = halfFloat ? gl.RGBA16F : gl.RGBA8;
  const colorSamples = gl.getInternalformatParameter(gl.RENDERBUFFER, colorFormat, gl.SAMPLES) as Int32Array;
  const depthSamples = gl.getInternalformatParameter(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, gl.SAMPLES) as Int32Array;
  const sampleCount = [4, 2].find(samples => colorSamples.includes(samples) && depthSamples.includes(samples)) ?? 0;
  const capture = new WebGLRenderTarget(1, 1, { type, resolveDepthBuffer: false });
  const highlights = new WebGLRenderTarget(1, 1, { type, depthBuffer: false });
  const glare = new WebGLRenderTarget(1, 1, { type, depthBuffer: false });
  const camera = new OrthographicCamera();
  const scene = new Scene();
  const geometry = new PlaneGeometry(2, 2);
  const extract = new ShaderMaterial({
    uniforms: { source: { value: capture.texture }, footprint: { value: new Vector2() } },
    depthTest: false,
    depthWrite: false,
    vertexShader: fullscreenVertex,
    fragmentShader: /* glsl */ `
      uniform sampler2D source;
      uniform vec2 footprint;
      varying vec2 screenUv;

      void main() {
        float visible = 0.0;
        for (int y = 0; y < 4; y++) {
          for (int x = 0; x < 4; x++) {
            vec2 offset = (vec2(float(x), float(y)) - 1.5) * 0.25;
            visible += texture2D(source, screenUv + footprint * offset).a;
          }
        }
        gl_FragColor = vec4(sqrt(visible / 16.0), 0.0, 0.0, 1.0);
      }
    `,
  });
  const kernel = glareKernel();
  const blur = new ShaderMaterial({
    uniforms: {
      source: { value: highlights.texture },
      texelSize: { value: new Vector2() },
      region: { value: new Vector4() },
      kernel: { value: kernel },
    },
    depthTest: false,
    depthWrite: false,
    vertexShader: fullscreenVertex,
    fragmentShader: /* glsl */ `
      uniform sampler2D source;
      uniform vec2 texelSize;
      uniform vec4 region;
      uniform vec3 kernel[${kernel.length}];
      varying vec2 screenUv;

      void main() {
        // Limit work to pixels that the depth-tested stellar visibility mask can reach.
        if (any(greaterThan(abs(screenUv - region.xy), region.zw))) {
          gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
          return;
        }
        float light = 0.0;
        for (int index = 0; index < ${kernel.length}; index++) {
          vec3 tap = kernel[index];
          vec2 uv = screenUv + texelSize * tap.xy;
          if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) continue;
          float coverage = texture2D(source, uv).r;
          light += coverage * coverage * tap.z;
        }
        // Square-root encoding preserves faint glare on 8-bit render targets.
        gl_FragColor = vec4(sqrt(light), 0.0, 0.0, 1.0);
      }
    `,
  });
  const composite = new ShaderMaterial({
    uniforms: {
      source: { value: capture.texture }, glare: { value: glare.texture },
      emission: { value: new Vector3() },
      pixelSize: { value: new Vector2() }, filterEdges: { value: false },
    },
    depthTest: false,
    depthWrite: false,
    vertexShader: fullscreenVertex,
    fragmentShader: /* glsl */ `
      uniform sampler2D source;
      uniform sampler2D glare;
      uniform vec3 emission;
      uniform vec2 pixelSize;
      uniform bool filterEdges;
      varying vec2 screenUv;

      vec3 displayAt(vec2 uv) {
        return clamp(texture2D(source, uv).rgb, 0.0, 1.0);
      }

      vec3 smoothEdge(vec3 center) {
        const vec3 luma = vec3(0.299, 0.587, 0.114);
        float nw = dot(displayAt(screenUv + vec2(-1.0, 1.0) * pixelSize), luma);
        float ne = dot(displayAt(screenUv + vec2(1.0, 1.0) * pixelSize), luma);
        float sw = dot(displayAt(screenUv + vec2(-1.0, -1.0) * pixelSize), luma);
        float se = dot(displayAt(screenUv + vec2(1.0, -1.0) * pixelSize), luma);
        float middle = dot(center, luma);
        float low = min(middle, min(min(nw, ne), min(sw, se)));
        float high = max(middle, max(max(nw, ne), max(sw, se)));
        if (high - low < max(0.045, high * 0.15)) return center;

        // Filter along the contrast edge, leaving low-contrast texture detail intact.
        vec2 direction = vec2(sw + se - nw - ne, nw + sw - ne - se);
        float reduction = max((nw + ne + sw + se) * 0.03125, 0.0078125);
        float scale = min(abs(direction.x), abs(direction.y)) + reduction;
        vec2 stepUv = clamp(direction / scale, -5.0, 5.0) * pixelSize;
        vec3 narrow = 0.5 * (displayAt(screenUv - stepUv / 6.0) + displayAt(screenUv + stepUv / 6.0));
        vec3 wide = 0.5 * narrow + 0.25 * (displayAt(screenUv - stepUv / 2.0) + displayAt(screenUv + stepUv / 2.0));
        float value = dot(wide, luma);
        return value < low || value > high ? narrow : wide;
      }

      void main() {
        vec3 display = displayAt(screenUv);
        if (filterEdges) display = smoothEdge(display);
        vec3 base = mix(display / 12.92, pow((display + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), display));
        float coverage = texture2D(glare, screenUv).r;
        vec3 spill = 1.0 - exp(-emission * coverage * coverage * 0.12);
        vec3 light = base + (1.0 - base) * spill;
        vec3 outputColor = mix(light * 12.92, 1.055 * pow(light, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), light));
        gl_FragColor = vec4(outputColor, 1.0);
      }
    `,
  });
  const quad = new Mesh(geometry, extract);
  quad.frustumCulled = false;
  scene.add(quad);

  return {
    begin(width: number, height: number, starBounds: Vector4, emission: Vector3) {
      // Large buffers fall back to edge filtering to bound multisample memory use.
      capture.samples = width * height <= 2_000_000 ? sampleCount : 0;
      capture.setSize(width, height);
      composite.uniforms.pixelSize.value.set(1 / width, 1 / height);
      composite.uniforms.filterEdges.value = capture.samples < 2;
      composite.uniforms.emission.value.copy(emission);
      const downsample = 4 * renderer.getPixelRatio();
      const blurWidth = Math.max(1, Math.ceil(width / downsample));
      const blurHeight = Math.max(1, Math.ceil(height / downsample));
      highlights.setSize(blurWidth, blurHeight);
      glare.setSize(blurWidth, blurHeight);
      blur.uniforms.texelSize.value.set(1 / blurWidth, 1 / blurHeight);
      const padding = kernelRadius + 2;
      blur.uniforms.region.value.set(starBounds.x, starBounds.y,
        starBounds.z + padding / blurWidth, starBounds.w + padding / blurHeight);
      renderer.setRenderTarget(capture);
    },
    present() {
      quad.material = extract;
      extract.uniforms.footprint.value.set(1 / highlights.width, 1 / highlights.height);
      renderer.setRenderTarget(highlights);
      renderer.render(scene, camera);

      quad.material = blur;
      renderer.setRenderTarget(glare);
      renderer.render(scene, camera);

      quad.material = composite;
      renderer.setRenderTarget(null);
      renderer.render(scene, camera);
    },
    dispose() {
      capture.dispose();
      highlights.dispose();
      glare.dispose();
      geometry.dispose();
      extract.dispose();
      blur.dispose();
      composite.dispose();
    },
  };
}
