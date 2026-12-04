import {
  BufferGeometry, Float32BufferAttribute, Mesh, NearestFilter, OrthographicCamera,
  Scene, ShaderMaterial, UnsignedByteType, WebGLRenderer, WebGLRenderTarget, type Texture,
} from 'three';
import type { GraphicsSettings } from './graphics-settings';

const width = 48, height = 27;
const minEV = -24, maxEV = 24;
// Scene luminance is not an exposure value. The sky needs additional low bins.
const minLogLuminance = -32, maxLogLuminance = 24;
const maxAutoEV = 18;
const clampEV = (value: number) => Math.max(minEV, Math.min(maxEV, value));

// In a dark-adapted view the perceived scene remains dim. Never normalize
// every measured luminance to middle grey. Use a continuous low-light target
// with a finite visual gain; manual photographic exposure is independent.
export function visualTargetEV(logLuminance: number) {
  const t = Math.max(0, Math.min(1, (logLuminance + 18) / 10));
  const target = .024 + (.18 - .024) * t * t * (3 - 2 * t);
  return Math.min(maxAutoEV, clampEV(Math.log2(target) - logLuminance));
}

// Meter a small area around the optical axis, not the brightest rim of the
// entire frame. Readback rows start at the bottom; camera centers at the top.
// Use a high percentile to protect surface and atmosphere highlights, while
// rejecting isolated bright samples that would dominate a narrow spot.
export function meteredEV(pixels: Uint8Array, center: readonly [number, number] = [.5, .5]) {
  const histogram = new Float64Array(256);
  const cx = Math.max(0, Math.min(1, center[0])) * width - .5;
  const cy = (1 - Math.max(0, Math.min(1, center[1]))) * height - .5;
  // Cap each sample at the third-brightest value in its 3×3 neighbourhood.
  // A resolved bright region survives; isolated stars or single-pixel spikes
  // cannot independently set the exposure.
  function supportedBin(x: number, y: number) {
    const bin = pixels[4 * (x + y * width)];
    let first = 0, second = 0;
    for (let ny = Math.max(0, y - 1); ny <= Math.min(height - 1, y + 1); ny++) {
      for (let nx = Math.max(0, x - 1); nx <= Math.min(width - 1, x + 1); nx++) {
        if (nx === x && ny === y) continue;
        const neighbour = pixels[4 * (nx + ny * width)];
        if (neighbour >= first) { second = first; first = neighbour; }
        else if (neighbour > second) second = neighbour;
      }
    }
    return Math.min(bin, second);
  }

  // The spot follows the optical axis. A broader highlight meter prevents
  // bright resolved terrain or atmosphere outside that spot from washing out.
  function percentileEV(sigmaX: number, sigmaY: number, percentile: number) {
    histogram.fill(0);
    let total = 0;
    for (let y = Math.max(0, Math.floor(cy - 3.5 * sigmaY)); y <= Math.min(height - 1, Math.ceil(cy + 3.5 * sigmaY)); y++) {
      for (let x = Math.max(0, Math.floor(cx - 3.5 * sigmaX)); x <= Math.min(width - 1, Math.ceil(cx + 3.5 * sigmaX)); x++) {
        const dx = (x - cx) / sigmaX, dy = (y - cy) / sigmaY;
        const weight = Math.exp(-.5 * (dx * dx + dy * dy));
        histogram[supportedBin(x, y)] += weight;
        total += weight;
      }
    }
    let cumulative = 0, bin = 255;
    for (let i = 0; i < 256; i++) {
      cumulative += histogram[i];
      if (cumulative >= total * percentile) { bin = i; break; }
    }
    const logLuminance = minLogLuminance + (maxLogLuminance - minLogLuminance) * bin / 255;
    return visualTargetEV(logLuminance);
  }

  const spotEV = percentileEV(1.15, 1.15, .95);
  const highlightEV = percentileEV(width * .12, height * .12, .98);
  // Preserve up to two stops of local dark adaptation without completely
  // blowing out the brighter surrounding region.
  // A small resolved crescent outside the spot must still restrain exposure.
  const peripheralEV = percentileEV(width * .5, height * .5, .995);
  return Math.min(spotEV, highlightEV + 2, peripheralEV + 3);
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
        // Integrate four sub-samples per metering cell to reduce aliasing as
        // a thin crescent or distant object crosses the low-resolution grid.
        vec2 offset = 0.25 / vec2(${width}.0, ${height}.0);
        vec3 light = 0.25 * (
          texture2D(source, screenUv + vec2(-offset.x, -offset.y)).rgb +
          texture2D(source, screenUv + vec2( offset.x, -offset.y)).rgb +
          texture2D(source, screenUv + vec2(-offset.x,  offset.y)).rgb +
          texture2D(source, screenUv + vec2( offset.x,  offset.y)).rgb);
        light = max(vec3(0.0), light) * (radianceRange / captureExposure);
        float luminance = dot(light, vec3(.2126, .7152, .0722));
        float encoded = clamp((log2(max(exp2(${minLogLuminance}.0), luminance)) - (${minLogLuminance}.0)) / ${maxLogLuminance - minLogLuminance}.0, 0.0, 1.0);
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
  let trailingTimer: ReturnType<typeof setTimeout> | undefined;
  let resample = false;

  function cancelTrailing() {
    if (trailingTimer !== undefined) clearTimeout(trailingTimer);
    trailingTimer = undefined;
  }

  function scheduleTrailing(invalidate: () => void) {
    if (trailingTimer !== undefined) return;
    trailingTimer = setTimeout(() => {
      trailingTimer = undefined;
      if (mode === 'auto' && !failed) invalidate();
    }, Math.max(0, 150 - (performance.now() - lastMeterTime)));
  }

  function reset() {
    generation++;
    cancelTrailing();
    resample = false;
    pending = initialized = failed = false;
    lastTime = 0;
    lastMeterTime = -Infinity;
    ev = desired = 0;
  }

  return {
    get diagnostics() {
      return { targetEV: desired, status: failed ? 'failed' : pending ? 'sampling' : initialized ? 'ready' : 'waiting' };
    },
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
      else ev += difference * (1 - Math.exp(-dt / (difference < 0 ? .18 : 2.4)));
      return ev;
    },
    sample(time: number, invalidate: () => void, center: readonly [number, number] = [.5, .5]) {
      if (mode !== 'auto') return false;
      if (!failed && pending) resample = true;
      else if (!failed && time - lastMeterTime < 150) scheduleTrailing(invalidate);
      else if (!failed) {
        cancelTrailing();
        resample = false;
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
          const reading = meteredEV(pixels, center);
          // RGBA8 captures have limited range. Change their pre-exposure in
          // steps so clipping and quantization are corrected by new readings.
          const nextEV = halfFloat ? reading : Math.min(maxAutoEV, clampEV(sampledEV + Math.max(-4, Math.min(4, reading - sampledEV))));
          // A single histogram bin is about 0.22 EV; hold within that band
          // rather than visibly chasing quantization noise in a static scene.
          if (!initialized || Math.abs(nextEV - desired) > .25) desired = nextEV;
          if (!initialized) {
            initialized = true;
            if (halfFloat) ev = desired;
            invalidate();
          } else if (Math.abs(desired - ev) > .035) invalidate();
          // A final camera frame can arrive during throttling or GPU readback.
          // Meter that frame too, even after camera motion has stopped.
          if (resample) {
            resample = false;
            scheduleTrailing(invalidate);
          }
        }).catch(error => {
          if (revision !== generation) return;
          pending = false;
          failed = true;
          cancelTrailing();
          console.warn('Automatic exposure metering failed', error);
        });
      }
      return Math.abs(desired - ev) > .035;
    },
    releaseTargets() { reset(); target.dispose(); },
    dispose() { reset(); target.dispose(); geometry.dispose(); material.dispose(); },
  };
}
