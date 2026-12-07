import {
  BufferGeometry, Float32BufferAttribute, Mesh, NearestFilter, OrthographicCamera,
  Scene, ShaderMaterial, UnsignedByteType, WebGLRenderer, WebGLRenderTarget, type Texture,
} from 'three';
import type { GraphicsSettings } from './graphics-settings';

import {
  width, height, minLogLuminance, maxLogLuminance, darkAdaptedEV,
  bins, clampEV, advanceExposureEV, meterDominantLuminance, exposureFromHistogram,
} from './exposure-model';
export { meteredEV, visualTargetEV, advanceExposureEV } from './exposure-model';
import { createGpuExposureHistogram } from './gpu-exposure-histogram';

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
        // Two bytes retain fine log-luminance precision in the RGBA8 readback.
        float code = floor(encoded * 65535.0 + 0.5);
        gl_FragColor = vec4(floor(code / 256.0) / 255.0, mod(code, 256.0) / 255.0, 0.0, 1.0);
      }
    `,
  });
  const scene = new Scene();
  const camera = new OrthographicCamera();
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  scene.add(mesh);
  const gpuHistogram = createGpuExposureHistogram(renderer, target.texture, geometry, vertexShader);
  let gpuDisabled = false;
  let usedGpuHistogram = Boolean(gpuHistogram);
  let ev = 0, desired = 0, lastTime = 0, lastMeterTime = -Infinity;
  let initialized = false, pending = false, failed = false, generation = 0;
  let mode: GraphicsSettings['exposureMode'] | undefined;
  let trailingTimer: ReturnType<typeof setTimeout> | undefined;
  let resample = false;
  let previousLog: number | undefined;
  let moving = false;
  let captureRevision = 0;
  let sampledCapture: { revision: number; center: readonly [number, number]; moving: boolean } | undefined;

  function cancelTrailing() {
    if (trailingTimer !== undefined) clearTimeout(trailingTimer);
    trailingTimer = undefined;
  }

  function scheduleTrailing(invalidate: () => void) {
    if (trailingTimer !== undefined) return;
    trailingTimer = setTimeout(() => {
      trailingTimer = undefined;
      if (mode === 'auto' && !failed) invalidate();
    }, Math.max(0, 120 - (performance.now() - lastMeterTime)));
  }

  function reset() {
    generation++;
    cancelTrailing();
    resample = false;
    previousLog = undefined;
    moving = false;
    captureRevision = 0;
    sampledCapture = undefined;
    pending = initialized = failed = false;
    lastTime = 0;
    lastMeterTime = -Infinity;
    ev = desired = 0;
  }

  return {
    get diagnostics() {
      return { targetEV: desired, backend: usedGpuHistogram && !gpuDisabled ? 'gpu-histogram' as const : 'cpu-histogram' as const, status: failed ? 'failed' : pending ? 'sampling' : initialized ? 'ready' : 'waiting' };
    },
    prepareShaders() {
      const previous = renderer.getRenderTarget();
      renderer.setRenderTarget(target);
      try { return Promise.all([renderer.compileAsync(scene, camera), gpuHistogram?.prepareShaders()]); }
      finally { renderer.setRenderTarget(previous); }
    },
    advance(nextMode: GraphicsSettings['exposureMode'], time: number, cameraMoving = false) {
      if (mode !== nextMode) { reset(); mode = nextMode; }
      if (mode !== 'auto') return 0;
      const dt = Math.min(.25, Math.max(0, (time - (lastTime || time)) / 1000));
      lastTime = time;
      moving = cameraMoving;
      ev = advanceExposureEV(ev, desired, dt);
      return ev;
    },
    sample(time: number, invalidate: () => void, center: readonly [number, number] = [.5, .5],
      reusedCapture = false, preferCpuHistogram = false) {
      if (mode !== 'auto') return false;
      if (!reusedCapture) captureRevision++;
      // Repeating the same pre-exposed capture, metering center and motion
      // policy cannot change the histogram. Do not enqueue a GPU readback
      // or schedule another idle frame merely to measure it again.
      if (sampledCapture?.revision === captureRevision
        && sampledCapture.center[0] === center[0] && sampledCapture.center[1] === center[1]
        && sampledCapture.moving === moving) return Math.abs(desired - ev) > .025;
      if (!failed && pending) resample = true;
      else if (!failed && time - lastMeterTime < 120) scheduleTrailing(invalidate);
      else if (!failed) {
        cancelTrailing();
        resample = false;
        pending = true;
        lastMeterTime = time;
        sampledCapture = { revision: captureRevision, center: [center[0], center[1]], moving };
        const revision = generation;
        const sampledEV = ev;
        const sampledMoving = moving;
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        // Reading only the small luminance grid preserves the same metering
        // model and reduces GPU work when rendering is under budget pressure.
        const gpu = gpuDisabled || preferCpuHistogram ? undefined : gpuHistogram;
        usedGpuHistogram = Boolean(gpu);
        const pixels = new Uint8Array(gpu ? 0 : width * height * 4);
        const votes = new Float32Array(gpu ? bins * 4 : 0);
        if (gpu) gpu.render(center);
        const readback = gpu
          ? renderer.readRenderTargetPixelsAsync(gpu.target, 0, 0, bins, 1, votes)
          : renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height, pixels);
        void readback.then(() => {
          if (revision !== generation) return;
          pending = false;
          let reading;
          if (gpu) {
            const histogram = new Float64Array(bins);
            let total = 0;
            for (let i = 0; i < bins; i++) {
              const weight = votes[i * 4];
              if (!Number.isFinite(weight) || weight < 0) throw new Error('Invalid GPU exposure histogram');
              histogram[i] = weight;
              total += weight;
            }
            if (!(total > 0)) throw new Error('Empty GPU exposure histogram');
            reading = exposureFromHistogram(histogram, previousLog, moving || sampledMoving, total);
          } else {
            reading = meterDominantLuminance(pixels, center, previousLog, moving || sampledMoving);
          }
          previousLog = reading.logLuminance;
          // Preserve bounded feedback for low dynamic range capture buffers.
          const nextEV = halfFloat ? reading.ev : clampEV(sampledEV + Math.max(-4, Math.min(4, reading.ev - sampledEV)));
          const deadband = moving ? .25 : .12;
          if (!initialized || Math.abs(nextEV - desired) > deadband
            || (nextEV === darkAdaptedEV && desired !== darkAdaptedEV)) desired = nextEV;
          if (!initialized) {
            initialized = true;
            if (halfFloat) ev = desired;
            invalidate();
          } else if (Math.abs(desired - ev) > .025) invalidate();
          // A final camera frame can arrive during throttling or GPU readback.
          // Meter that frame too, even after camera motion has stopped.
          if (resample) {
            resample = false;
            scheduleTrailing(invalidate);
          }
        }).catch(error => {
          if (revision !== generation) return;
          pending = false;
          cancelTrailing();
          if (gpu) {
            // Some drivers expose the extensions but cannot read float
            // targets reliably. Fall back to the same CPU histogram model.
            gpuDisabled = true;
            sampledCapture = undefined;
            console.warn('GPU exposure histogram unavailable; using CPU metering', error);
            invalidate();
          } else {
            failed = true;
            console.warn('Automatic exposure metering failed', error);
          }
        });
      }
      return Math.abs(desired - ev) > .025;
    },
    releaseTargets() { reset(); target.dispose(); gpuHistogram?.releaseTargets(); },
    dispose() { reset(); target.dispose(); gpuHistogram?.dispose(); geometry.dispose(); material.dispose(); },
  };
}
