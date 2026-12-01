import {
  HalfFloatType, Mesh, OrthographicCamera, PlaneGeometry, Scene, ShaderMaterial,
  Vector2, WebGLRenderer, WebGLRenderTarget,
} from 'three';

const fullscreenVertex = /* glsl */ `
  varying vec2 screenUv;
  void main() {
    screenUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

export function createStellarBloom(renderer: WebGLRenderer) {
  const gl = renderer.getContext() as WebGL2RenderingContext;
  const colorSamples = gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA16F, gl.SAMPLES) as Int32Array;
  const depthSamples = gl.getInternalformatParameter(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, gl.SAMPLES) as Int32Array;
  const sampleCount = [4, 2].find(samples => colorSamples.includes(samples) && depthSamples.includes(samples)) ?? 0;
  const capture = new WebGLRenderTarget(1, 1, { type: HalfFloatType, resolveDepthBuffer: false });
  const highlights = new WebGLRenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false });
  const horizontal = new WebGLRenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false });
  const vertical = new WebGLRenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false });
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
        vec3 light = vec3(0.0);
        for (int y = 0; y < 4; y++) {
          for (int x = 0; x < 4; x++) {
            vec2 offset = (vec2(float(x), float(y)) - 1.5) * 0.25;
            vec3 sourceColor = texture2D(source, screenUv + footprint * offset).rgb;
            light += max(sourceColor - 1.0, vec3(0.0));
          }
        }
        gl_FragColor = vec4(light / 16.0, 1.0);
      }
    `,
  });
  const blur = new ShaderMaterial({
    uniforms: {
      source: { value: highlights.texture },
      direction: { value: new Vector2() },
    },
    depthTest: false,
    depthWrite: false,
    vertexShader: fullscreenVertex,
    fragmentShader: /* glsl */ `
      uniform sampler2D source;
      uniform vec2 direction;
      varying vec2 screenUv;

      vec3 sampleLight(float offset) {
        vec2 uv = screenUv + direction * offset;
        if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return vec3(0.0);
        return texture2D(source, uv).rgb;
      }

      void main() {
        vec3 light = sampleLight(0.0);
        float weights = 1.0;
        for (int index = 1; index <= 7; index++) {
          float offset = float(index);
          float weight = exp(-offset * offset / 18.0);
          light += (sampleLight(-offset) + sampleLight(offset)) * weight;
          weights += weight * 2.0;
        }
        gl_FragColor = vec4(light / weights, 1.0);
      }
    `,
  });
  const composite = new ShaderMaterial({
    uniforms: {
      source: { value: capture.texture }, glare: { value: vertical.texture },
      pixelSize: { value: new Vector2() }, filterEdges: { value: false },
    },
    depthTest: false,
    depthWrite: false,
    vertexShader: fullscreenVertex,
    fragmentShader: /* glsl */ `
      uniform sampler2D source;
      uniform sampler2D glare;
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
        vec3 spill = 1.0 - exp(-texture2D(glare, screenUv).rgb * 0.15);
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
    begin(width: number, height: number) {
      // Large buffers fall back to edge filtering to bound multisample memory use.
      capture.samples = width * height <= 2_000_000 ? sampleCount : 0;
      capture.setSize(width, height);
      composite.uniforms.pixelSize.value.set(1 / width, 1 / height);
      composite.uniforms.filterEdges.value = capture.samples < 2;
      const downsample = 4 * renderer.getPixelRatio();
      const blurWidth = Math.max(1, Math.ceil(width / downsample));
      const blurHeight = Math.max(1, Math.ceil(height / downsample));
      highlights.setSize(blurWidth, blurHeight);
      horizontal.setSize(blurWidth, blurHeight);
      vertical.setSize(blurWidth, blurHeight);
      renderer.setRenderTarget(capture);
    },
    present() {
      quad.material = extract;
      extract.uniforms.footprint.value.set(1 / highlights.width, 1 / highlights.height);
      renderer.setRenderTarget(highlights);
      renderer.render(scene, camera);

      quad.material = blur;
      blur.uniforms.source.value = highlights.texture;
      blur.uniforms.direction.value.set(1 / horizontal.width, 0);
      renderer.setRenderTarget(horizontal);
      renderer.render(scene, camera);

      blur.uniforms.source.value = horizontal.texture;
      blur.uniforms.direction.value.set(0, 1 / vertical.height);
      renderer.setRenderTarget(vertical);
      renderer.render(scene, camera);

      quad.material = composite;
      renderer.setRenderTarget(null);
      renderer.render(scene, camera);
    },
    dispose() {
      capture.dispose();
      highlights.dispose();
      horizontal.dispose();
      vertical.dispose();
      geometry.dispose();
      extract.dispose();
      blur.dispose();
      composite.dispose();
    },
  };
}
