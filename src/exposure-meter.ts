import {
  BufferGeometry, Float32BufferAttribute, Mesh, NearestFilter, OrthographicCamera,
  Scene, ShaderMaterial, UnsignedByteType, WebGLRenderer, WebGLRenderTarget, type Texture,
} from 'three';
import type { GraphicsSettings } from './graphics-settings';

const width = 96, height = 54;
const minEV = -24, maxEV = 24;
// Scene luminance is not an exposure value. The sky needs additional low bins.
const minLogLuminance = -32, maxLogLuminance = 24;
// One dark-adapted sensitivity for all scenes. The exposure is not
// normalized to the apparent size, framing or contrast of faint objects.
const darkAdaptedEV = 16;
const maxAutoEV = darkAdaptedEV;
const motionHoldMs = 180;
const clampEV = (value: number) => Math.max(minEV, Math.min(maxEV, value));

// Keep sensitivity constant below the dark-adapted reference. Transition
// smoothly to ordinary exposure metering for brighter resolved objects.
// This is a shared camera response, not a map-specific exposure mode.
export function visualTargetEV(logLuminance: number) {
  // A soft minimum between the fully adapted sensitivity and ordinary
  // photopic exposure. The one-stop knee is monotone and differentiable.
  const photographicEV = Math.log2(.18) - logLuminance;
  const difference = darkAdaptedEV - photographicEV;
  const knee = .75;
  const reduction = difference <= -knee ? 0 : difference >= knee ? difference
    : (difference + knee) ** 2 / (4 * knee);
  return clampEV(darkAdaptedEV - reduction);
}

function smoothUnit(value: number) {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
}

// Minor changes should not cause exposure pumping. A substantial transition
// to real daylight or an intense emitter may still adapt quickly.
export function advanceExposureEV(ev: number, desired: number, dt: number) {
  const difference = desired - ev;
  if (Math.abs(difference) <= .035) return desired;
  const dimTransition = Math.min(ev, desired) >= 8;
  // Recover sensitivity rapidly after leaving a bright object. Small
  // downward corrections in an already dark scene remain damped.
  const tau = difference > 0 ? .65 : dimTransition ? 3.5 : .18;
  const step = difference * (1 - Math.exp(-dt / tau));
  const limit = dimTransition && difference < 0 ? .65 * dt : Infinity;
  return ev + Math.max(-limit, Math.min(limit, step));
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
  function percentileLog(sigmaX: number, sigmaY: number, percentile: number, centerX = cx, centerY = cy) {
    histogram.fill(0);
    let total = 0;
    for (let y = Math.max(0, Math.floor(centerY - 3.5 * sigmaY)); y <= Math.min(height - 1, Math.ceil(centerY + 3.5 * sigmaY)); y++) {
      for (let x = Math.max(0, Math.floor(centerX - 3.5 * sigmaX)); x <= Math.min(width - 1, Math.ceil(centerX + 3.5 * sigmaX)); x++) {
        const dx = (x - centerX) / sigmaX, dy = (y - centerY) / sigmaY;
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
    return logLuminance;
  }

  // Meter broad resolved structure around the frame centre, independently
  // of the navigation pivot. A faint nucleus or spiral arm crossing the
  // optical axis may retain highlight headroom instead of dimming the sky.
  // Restore precise spot metering continuously as absolute luminance rises.
  const spotLog = percentileLog(2.3, 2.3, .95);
  const spotAllowance = 3 * (1 - smoothUnit((spotLog + 13) / 5));
  const spotEV = visualTargetEV(spotLog) + spotAllowance;
  const highlightEV = visualTargetEV(percentileLog(width, height, .98, width / 2 - .5, height / 2 - .5));
  const peripheralEV = visualTargetEV(percentileLog(width, height, .995, width / 2 - .5, height / 2 - .5));
  // A small bright disk may not survive the spatial support filter but can
  // still deliver considerable light to the eye. Estimate its area-weighted
  // energy separately from the robust diffuse histogram. Bound each sample
  // so a moving subpixel source cannot cause arbitrarily large EV swings.
  let glare = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    const luminance = 2 ** (minLogLuminance + (maxLogLuminance - minLogLuminance) * pixels[i] / 255);
    const weight = Math.max(0, Math.min(1, (luminance - .4) / 1.6));
    glare += Math.min(64, luminance) * weight * weight * (3 - 2 * weight);
  }
  glare /= width * height;
  const glareEV = Math.log2(.06 / Math.max(1e-12, glare));
  return clampEV(Math.min(darkAdaptedEV, spotEV, highlightEV + 1.5, peripheralEV + 3, glareEV));
}

// Allow only protection against genuinely bright light during navigation.
export function navigationExposureTarget(ev: number, desired: number, reading: number, next: number) {
  return reading < 6 && next < ev - 2 ? Math.min(desired, next) : desired;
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
  let lastMotionTime = -Infinity, motionRevision = 0;
  const holding = (time: number) => time - lastMotionTime < motionHoldMs;

  function cancelTrailing() {
    if (trailingTimer !== undefined) clearTimeout(trailingTimer);
    trailingTimer = undefined;
  }

  function scheduleTrailing(invalidate: () => void, minimumDelay = 0) {
    if (trailingTimer !== undefined) return;
    trailingTimer = setTimeout(() => {
      trailingTimer = undefined;
      if (mode === 'auto' && !failed) invalidate();
    }, Math.max(minimumDelay, 150 - (performance.now() - lastMeterTime)));
  }

  function reset() {
    generation++;
    cancelTrailing();
    resample = false;
    lastMotionTime = -Infinity;
    motionRevision++;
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
    advance(nextMode: GraphicsSettings['exposureMode'], time: number, cameraMoving = false) {
      if (mode !== nextMode) { reset(); mode = nextMode; }
      if (mode !== 'auto') return 0;
      const dt = Math.min(.25, Math.max(0, (time - (lastTime || time)) / 1000));
      lastTime = time;
      if (cameraMoving) {
        if (!holding(time) && initialized) desired = ev;
        lastMotionTime = time;
        motionRevision++;
      }
      // Hold the ordinary exposure during navigation. Bright-source
      // protection can still reduce it immediately.
      if (!holding(time) || desired < ev) ev = advanceExposureEV(ev, desired, dt);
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
        const sampledMotion = motionRevision;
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
          const deadband = nextEV >= 8 && desired >= 8 ? .65 : .25;
          const now = performance.now();
          const unsettled = holding(now) || sampledMotion !== motionRevision;
          if (!initialized) desired = nextEV;
          else if (unsettled) {
            desired = navigationExposureTarget(ev, desired, reading, nextEV);
            scheduleTrailing(invalidate, Math.max(0, lastMotionTime + motionHoldMs - now));
          } else if (Math.abs(nextEV - desired) > deadband
            || (nextEV === darkAdaptedEV && desired !== darkAdaptedEV)) desired = nextEV;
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
      return (!holding(time) || desired < ev) && Math.abs(desired - ev) > .035;
    },
    releaseTargets() { reset(); target.dispose(); },
    dispose() { reset(); target.dispose(); geometry.dispose(); material.dispose(); },
  };
}
