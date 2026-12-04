import {
  BufferGeometry, Float32BufferAttribute, Mesh, NearestFilter, OrthographicCamera,
  Scene, ShaderMaterial, UnsignedByteType, WebGLRenderer, WebGLRenderTarget, type Texture,
} from 'three';
import type { GraphicsSettings } from './graphics-settings';

const width = 48, height = 27;
const minEV = -24, maxEV = 24;
const maxAutoEV = 16;
const clampEV = (value: number) => Math.max(minEV, Math.min(maxEV, value));

// Centre-weighted highlight metering protects small resolved planets and stars.
// A single point sample has less than 1% of the total weight.
export function meteredEV(pixels: Uint8Array) {
  const histogram = new Float64Array(256);
  let total = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = (x + .5) / width * 2 - 1;
      const dy = (y + .5) / height * 2 - 1;
      const weight = 1 + 5 * Math.exp(-4 * (dx * dx + dy * dy));
      histogram[pixels[4 * (x + y * width)]] += weight;
      total += weight;
    }
  }
  let cumulative = 0, bin = 255;
  for (let i = 0; i < 256; i++) {
    cumulative += histogram[i];
    if (cumulative >= total * .99) { bin = i; break; }
  }
  const logLuminance = minEV + (maxEV - minEV) * bin / 255;
  return Math.min(maxAutoEV, clampEV(Math.log2(.25) - logLuminance));
}

export function createExposureMeter(renderer: WebGLRenderer, source: Texture,
  radianceRange: { value: number }, captureExposure: { value: number },
  vertexShader: string, halfFloat: boolean) {
  const target = new WebGLRenderTarget(width, height, {
    type: UnsignedByteType, depthBuffer: false, minFilter: NearestFilter, magFilter: NearestFilter,
  });
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  geometry.setAttribute('uv', new Float32BufferAttribute([0, 0, 2, 0, 0, 2], 2));
  const material = new ShaderMaterial({
    vertexShader, depthTest: false, depthWrite: false, toneMapped: false,
    uniforms: { source: { value: source }, radianceRange, captureExposure },
    fragmentShader: /* glsl */ `
      varying vec2 screenUv;
      uniform sampler2D source;
      uniform float radianceRange;
      uniform float captureExposure;
      void main() {
        vec3 light = max(vec3(0.0), texture2D(source, screenUv).rgb) * (radianceRange / captureExposure);
        float luminance = dot(light, vec3(.2126, .7152, .0722));
        float encoded = clamp((log2(max(exp2(-24.0), luminance)) + 24.0) / 48.0, 0.0, 1.0);
        gl_FragColor = vec4(vec3(encoded), 1.0);
      }
    `,
  });
  const scene = new Scene();
  const camera = new OrthographicCamera();
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  scene.add(mesh);
  let ev = 0, desired = 0, lastTime = 0, lastMeterTime = -Infinity;
  let initialized = false, pending = false, failed = false, generation = 0;
  let mode: GraphicsSettings['exposureMode'] | undefined;

  function reset() {
    generation++;
    pending = initialized = failed = false;
    lastTime = 0;
    lastMeterTime = -Infinity;
    ev = desired = 0;
  }

  return {
    prepareShaders() {
      const previous = renderer.getRenderTarget();
      renderer.setRenderTarget(target);
      try { return renderer.compileAsync(scene, camera); }
      finally { renderer.setRenderTarget(previous); }
    },
    advance(nextMode: GraphicsSettings['exposureMode'], time: number) {
      if (mode !== nextMode) { reset(); mode = nextMode; }
      if (mode !== 'auto') return 0;
      const dt = Math.min(.1, Math.max(0, (time - (lastTime || time)) / 1000));
      lastTime = time;
      const difference = desired - ev;
      if (Math.abs(difference) <= .035) ev = desired;
      else ev += difference * (1 - Math.exp(-dt / (difference < 0 ? .18 : 1.1)));
      return ev;
    },
    sample(time: number, invalidate: () => void) {
      if (mode !== 'auto') return false;
      if (!pending && !failed && time - lastMeterTime >= 150) {
        pending = true;
        lastMeterTime = time;
        const revision = generation;
        const sampledEV = ev;
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        const pixels = new Uint8Array(width * height * 4);
        void renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height, pixels).then(() => {
          if (revision !== generation) return;
          pending = false;
          const reading = meteredEV(pixels);
          // RGBA8 captures have limited range. Change their pre-exposure in
          // steps so clipping and quantization are corrected by new readings.
          desired = halfFloat ? reading : Math.min(maxAutoEV, clampEV(sampledEV + Math.max(-4, Math.min(4, reading - sampledEV))));
          if (!initialized) {
            initialized = true;
            if (halfFloat) ev = desired;
            invalidate();
          } else if (Math.abs(desired - ev) > .035) invalidate();
        }).catch(error => {
          if (revision !== generation) return;
          pending = false;
          failed = true;
          console.warn('Automatic exposure metering failed', error);
        });
      }
      return Math.abs(desired - ev) > .035;
    },
    releaseTargets() { reset(); target.dispose(); },
    dispose() { reset(); target.dispose(); geometry.dispose(); material.dispose(); },
  };
}
