import type { Moon } from './satellites';
import { Color, WebGLRenderer } from 'three';
import { smoothStep } from './camera-motion';
import { createFrameProfiler } from './frame-quality';
import { createGpuExecutor } from './engine/rendering/core/gpu-executor';
import { createGalaxyLayer } from './galaxy-layer';
import type { GalaxyFrame } from './galaxy-camera';
import { captureChange, RenderFrame } from './render-frame';
import { systemGalaxyFrame } from './scale-flight';
import { systems, type StarSystem } from './galaxy';
import { clamp, planetAppearance, type Planet } from './planets';
import { textureWidth } from './terrain';
import { createStartupAssets, type StartupProgress } from './startup-assets';
import { createStartupStep, nextStartupPaint, prepareShaderJobs, waitForStartupGpu } from './startup-scheduler';
import { defaultGraphicsSettings, type GraphicsSettings } from './graphics-settings';
import { createHdrPipeline } from './hdr-pipeline';
import { createRadiancePolicy } from './radiance-policy';
import type { SpaceCamera, SpaceScene, Vec3 } from './space-scene';
import { createSystemLayer } from './system-layer';
import { sameSpaceCamera } from './space-camera-cache';
import { extractCameraSnapshot } from './engine/rendering/core/camera-snapshot';
import { SceneInput, extractGalaxySnapshot } from './engine/rendering/core/scene-snapshot';
import type { MeshPose } from './engine/rendering/core/local-mesh';

import { advanceScaleProgress } from './flight-clock';

const scaleFlightDuration = 1800;
const frameHistoryWindow = 2000;
const frameHistoryLimit = 240;
const frameHistoryIdleGap = 1000;

export type SpaceDestination = 'galaxy' | StarSystem | null;

interface RenderPerformance {
  frameTime: number;
  interval?: number;
  cpuScene: number;
  cpuPost: number;
  dispatchDelay: number;
  sceneDrawCalls: number;
  postDrawCalls: number;
  triangles: number;
  points: number;
  textures: number;
  geometries: number;
  width: number;
  height: number;
  pixelRatio: number;
  nativeWidth: number;
  nativeHeight: number;
  renderScale: number;
  appliedScale: number;
  samples: number;
  atmosphereDetail?: number;
  bloomTargetBytes: number;
  galaxyVolumeTargetBytes?: number;
  galaxyVolumeSize?: readonly [number, number];
  galaxyVolumeBudget?: number;
  galaxyVolumeSamples?: number;
  galaxyVolumeReprojection?: boolean;
  galaxyVolumeTranslatedReprojection?: boolean;
  galaxyVolumeCheckerboard?: boolean;
  galaxyVolumeSupportUpscale?: boolean;
  galaxySubmittedStars?: number;
  galaxyTotalStars?: number;
  flying: boolean;
  realtimePlayback: boolean;
  cameraDistance?: number;
  exposure: ReturnType<typeof createHdrPipeline>['exposureDiagnostics'];
  reusedCapture: boolean;
}

type ContextLossDiagnostics = {
  status: string;
  destination?: string;
  buffer: [number, number];
  textures: number;
  geometries: number;
  compatibilityMode: boolean;
};
const frameCheckInterval = 120;
const recoveryPendingKey = 'space-renderer-recovery-pending';

export class WebGLUnavailableError extends Error {
  constructor(readonly status: string) {
    super('Could not create a WebGL 2 context');
  }
}

interface FlightMarker {
  x: number;
  y: number;
  opacity: number;
  ringOpacity: number;
}

export interface GalaxyFlightFrame {
  sky: GalaxyFrame;
  system: StarSystem;
  progress: number;
  marker?: FlightMarker;
}

export function createSpaceRenderer(canvas: HTMLCanvasElement, events: {
  onStartup: (progress: StartupProgress) => void;
  onFlight: (flying: boolean) => void;
  onGalaxyFlight: (frame: GalaxyFlightFrame) => void;
  onFrame: (scene: NonNullable<SpaceDestination>) => void;
  onContextLost: (diagnostics: ContextLossDiagnostics) => void;
  onContextRestored: () => void;
  onError: (error: unknown) => void;
}, initialPlanet?: Planet | Moon) {
  const contextOptions = { alpha: false, antialias: false, premultipliedAlpha: false };
  let status = '';
  const onCreationError = (event: Event) => { status = (event as WebGLContextEvent).statusMessage; };
  canvas.addEventListener('webglcontextcreationerror', onCreationError);
  let context: WebGL2RenderingContext | null;
  try {
    context = canvas.getContext('webgl2', contextOptions) as WebGL2RenderingContext | null;
  } finally {
    canvas.removeEventListener('webglcontextcreationerror', onCreationError);
  }
  if (!context) throw new WebGLUnavailableError(status);
  const gl = context;
  const coarsePointer = window.matchMedia('(pointer: coarse)').matches;
  let recoveryPending = false;
  try {
    recoveryPending = sessionStorage.getItem(recoveryPendingKey) === '1';
    if (recoveryPending) sessionStorage.removeItem(recoveryPendingKey);
  } catch { /* Storage may be unavailable in embedded browsers. */ }
  const compatibilityMode = coarsePointer || recoveryPending;
  const renderer = new WebGLRenderer({ canvas, context: gl, ...contextOptions });
  renderer.autoClear = false;
  let shaderFailed = false;
  renderer.debug.onShaderError = (context, program, vertex, fragment) => {
    shaderFailed = true;
    console.error('WebGL shader failed', context.getProgramInfoLog(program),
      context.getShaderInfoLog(vertex), context.getShaderInfoLog(fragment));
  };
  const hdr = createHdrPipeline(renderer, { compatibilityMode });
  const currentFrame = new RenderFrame();
  const background = new Color(0x000000);
  const policy = createRadiancePolicy();
  const galaxyLayer = createGalaxyLayer(renderer, hdr.radianceScale, policy.skyGain, policy.pointGain);
  const startupAssets = createStartupAssets();
  let localSceneRevision = 0;
  const executor = createGpuExecutor(gl);
  const systemLayer = createSystemLayer(renderer, hdr.radianceScale, policy, galaxyLayer.drawPanorama, invalidateScene, startupAssets, galaxyLayer.lensedStars, 'full', invalidate, executor.resources);
  const profiler = createFrameProfiler(gl);
  if (recoveryPending) {
    systemLayer.reduceResourceUse();
  }
  let bufferLimits = readBufferLimits();
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const listeners = new AbortController();
  const { signal } = listeners;
  let destination: SpaceDestination = null;
  let sceneSystem: StarSystem | undefined;
  let stellarRadius = 0;
  let galaxy: GalaxyFrame | undefined;
  // Reuse the HDR capture only for an identical camera, pixel grid and
  // pre-exposure. No reprojection or stale moving-camera images.
  let galaxyCapture: { frame: GalaxyFrame; width: number; height: number;
    density: number; radianceScale: number; skyGain: number; pointGain: number } | undefined;
  let localCapture: { revision: number; width: number; height: number; density: number;
    radianceScale: number } | undefined;
  let local: { camera: SpaceCamera; hours: number } | undefined;
  let progress: number | undefined;
  let previousTime: number | undefined;
  let lastDispatchTime: number | undefined;
  let flying = false;
  let contextLost = false;
  let failed = false;
  let presented: SpaceDestination = null;
  let startupFrameComplete = false;
  let pendingPresentation: object | undefined;
  let framesUntilCheck = 0;
  let constrained = recoveryPending;
  let startupReady = false;
  let disposed = false;
  let sceneInput: SceneInput | undefined;
  let contextRevision = 0;
  let systemRevision = 0;
  let sharedShadersReady = false;
  let systemShadersReady = false;
  let frame = 0;
  let requestedAt = 0;
  let updateSystem: { draw: FrameRequestCallback; slowPlayback: boolean } | undefined;
  let width = 0, height = 0, density = 0;
  let nativeDensity = 1;
  let settings = defaultGraphicsSettings;
  let exposurePose: { domain: number; values: number[] } | undefined;
  let performanceFrame: RenderPerformance | undefined;
  const frameHistory: { time: number; interval: number }[] = [];
  let gpuRenderer: string | undefined;

  function invalidate() {
    if (!disposed && destination && !failed && !contextLost && !document.hidden && !frame) {
      requestedAt = performance.now();
      frame = requestAnimationFrame(draw);
    }
  }

  // Asynchronous terrain, cloud and stellar resource changes must
  // invalidate a local capture, unlike exposure-only frame requests.
  function invalidateScene() {
    localSceneRevision++;
    invalidate();
  }

  function sameGalaxyFrame(a: GalaxyFrame, b: GalaxyFrame) {
    return a.width === b.width && a.height === b.height && a.verticalFov === b.verticalFov
      && (a.center?.[0] ?? .5) === (b.center?.[0] ?? .5)
      && (a.center?.[1] ?? .5) === (b.center?.[1] ?? .5)
      && a.position.every((value, i) => value === b.position[i])
      && a.forward.every((value, i) => value === b.forward[i])
      && a.up.every((value, i) => value === b.up[i]);
  }

  function setFlying(next: boolean) {
    if (flying === next) return;
    flying = next;
    events.onFlight(next);
  }

  function resizeViewport() {
    const nextWidth = Math.max(1, canvas.clientWidth);
    const nextHeight = Math.max(1, canvas.clientHeight);
    if (width === nextWidth && height === nextHeight) return;
    width = nextWidth;
    height = nextHeight;
    localSceneRevision++;
    systemLayer.resize(width, height);
  }

  function readBufferLimits() {
    const [maxWidth, maxHeight] = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array;
    const maxSize = Math.min(renderer.capabilities.maxTextureSize, gl.getParameter(gl.MAX_RENDERBUFFER_SIZE));
    return { width: Math.min(maxWidth, maxSize), height: Math.min(maxHeight, maxSize) };
  }

  function resizeBuffer(renderScale = settings.quality.renderScale) {
    nativeDensity = window.devicePixelRatio || 1;
    const requestedDensity = nativeDensity * renderScale / 100;
    const recoveryLimit = constrained ? Math.sqrt(1_000_000 / (width * height)) : Infinity;
    const nextDensity = Math.min(requestedDensity, recoveryLimit, bufferLimits.width / width, bufferLimits.height / height);
    const bufferWidth = Math.max(1, Math.floor(width * nextDensity));
    const bufferHeight = Math.max(1, Math.floor(height * nextDensity));
    if (density === nextDensity && canvas.width === bufferWidth && canvas.height === bufferHeight) return;
    density = nextDensity;
    renderer.setDrawingBufferSize(width, height, density);
    // Three.js floors the dimensions, which can produce a zero-sized buffer on a narrow layout.
    if (!canvas.width || !canvas.height) renderer.setDrawingBufferSize(bufferWidth, bufferHeight, 1);
    framesUntilCheck = 0;
  }

  function reduceResourceUse() {
    galaxyCapture = localCapture = undefined;
    constrained = true;
    recoveryPending = true;
    try {
      sessionStorage.setItem(recoveryPendingKey, '1');
    } catch { /* Continue with reduced settings for this renderer. */ }
    profiler.reset(contextLost);
    executor.reset(contextLost);
    systemLayer.reduceResourceUse();
    if (!contextLost) hdr.releaseTargets();
    framesUntilCheck = 0;
  }

  function begin(multisample = false) {
    hdr.begin(canvas.width, canvas.height, multisample);
    renderer.setClearColor(background, 0);
    renderer.clear();
  }

  function reportRenderError(error: unknown) {
    if (gl.isContextLost()) return;
    failed = true;
    executor.reset();
    cancelAnimationFrame(frame);
    frame = 0;
    setFlying(false);
    events.onError(error);
  }

  const initialAppearance = initialPlanet ? 'parent' in initialPlanet ? initialPlanet.appearance : planetAppearance(initialPlanet) : undefined;
  const appearances = [...(initialAppearance ? [initialAppearance] : []),
    ...systems.flatMap(system => system.planets.map(planetAppearance))];
  const initialDetail = initialAppearance && !recoveryPending ? { appearance: initialAppearance,
    width: Math.min(textureWidth, renderer.capabilities.maxTextureSize,
      coarsePointer ? 1024 : textureWidth) } : undefined;
  let assetProgress: StartupProgress = { label: '행성 지형 및 대기 데이터 준비' };
  let showingAssetProgress = false;
  const assetsReady = startupAssets.prepare(appearances, (completed, total) => {
    assetProgress = { label: '행성 지형 및 대기 데이터 준비', completed, total };
    if (!disposed && showingAssetProgress) events.onStartup(assetProgress);
  }, initialDetail);
  // Attach a handler immediately even while the GPU phase is in progress.
  void assetsReady.catch(() => {});

  function prepareSystem() {
    const input = sceneInput;
    if (!input || !startupReady || contextLost || disposed) return;
    const world = input.world;
    systemShadersReady = false;
    const revision = ++systemRevision;
    const context = contextRevision;
    const current = () => !disposed && !contextLost && !gl.isContextLost()
      && revision === systemRevision && context === contextRevision && sceneInput === input;
    const firstPlanet = !startupFrameComplete && initialPlanet && world.planets.some(p => p.id === initialPlanet.id)
      ? initialPlanet.id : undefined;
    const step = createStartupStep(nextStartupPaint, current);
    const prepareOptics = (work: () => void) => step(async () => {
      // Finish the previous GPU submission before adding another body's
      // optical bake. Independent CPU column requests remain concurrent.
      if (!await waitForStartupGpu(gl, current)) throw new Error('Optical GPU preparation cancelled');
      work();
      if (!await waitForStartupGpu(gl, current)) throw new Error('Optical GPU preparation cancelled');
    });
    void systemLayer.setScene(world, firstPlanet, prepareOptics).then(async () => {
      if (!current()) return;
      if (firstPlanet) {
        const step = createStartupStep(nextStartupPaint, current);
        await systemLayer.prepareInitialHorizon(firstPlanet, work => step(async () => {
          work();
          await waitForStartupGpu(gl, current);
        }));
      }
      if (!current()) return;
      input.applyPositions((id, position) => systemLayer.setPlanetPosition(id, position));
      input.applyMeshPoses(systemLayer.setMeshPose);
      systemShadersReady = true;
      invalidate();
    }).catch(error => {
      if (!disposed && revision === systemRevision && context === contextRevision) reportRenderError(error);
    });
  }

  function prepareStartup() {
    const revision = contextRevision;
    startupReady = sharedShadersReady = systemShadersReady = false;
    showingAssetProgress = false;
    const isCurrent = () => !disposed && revision === contextRevision && !contextLost && !gl.isContextLost();
    const step = createStartupStep(nextStartupPaint, isCurrent);
    // Set the HDR capture target only while each compilation is submitted.
    // Never keep a temporary renderer state across a browser paint.
    const captureJobs = [...galaxyLayer.shaderJobs(), ...systemLayer.catalogueShaderJobs(appearances)];
    const jobs = [
      { name: 'HDR', compile: () => hdr.prepareShaders() },
      ...captureJobs.map(job => ({ name: job.name, compile: () => hdr.prepareCaptureShaders(job.compile) })),
    ];
    const gpuStep = (work: () => void) => step(async () => {
      work();
      await waitForStartupGpu(gl, isCurrent);
    });
    void (async () => {
      await prepareShaderJobs(jobs, step, (completed, total, shaderTask) => {
        if (isCurrent()) events.onStartup({ label: '공통 셰이더 사전 컴파일', completed, total, shaderTask });
      });
      await nextStartupPaint();
      if (!isCurrent()) return;
      events.onStartup({ label: '공통 GPU 리소스 생성' });
      await step(() => { resizeViewport(); resizeBuffer(); });
      await gpuStep(() => galaxyLayer.prepareResources());
      await systemLayer.prepareSharedResources(systems.find(system => system.blackHole)?.position, gpuStep);
      if (!isCurrent()) return;
      showingAssetProgress = true;
      events.onStartup(assetProgress);
      await assetsReady;
      showingAssetProgress = false;
      if (!isCurrent()) return;
      if (shaderFailed) throw new Error('A WebGL shader failed during startup');
      events.onStartup({ label: '첫 화면 준비', ready: true });
      await step(() => {
        startupReady = sharedShadersReady = true;
        prepareSystem();
        invalidate();
      });
    })().catch(error => {
      if (isCurrent()) reportRenderError(error);
    });
  }

  function draw(time: number) {
    frame = 0;
    const frameRequestedAt = requestedAt;
    try {
      renderFrame(time, frameRequestedAt);
    } catch (error) {
      reportRenderError(error);
    }
  }

  // Detect navigation from the actual camera pose, not from the exposure
  // mode. Local offsets are normalized by viewing distance so orbital
  // playback that translates camera and target together is ignored.
  function exposureCameraMoving(overview?: GalaxyFrame, view?: SpaceCamera) {
    let pose: typeof exposurePose;
    if (progress === 0 && overview) {
      const length = Math.max(1, Math.hypot(...overview.position));
      pose = { domain: 0, values: [
        ...overview.position.map(v => v / length), Math.log(length),
        ...overview.forward, ...overview.up, overview.verticalFov / 90,
        ...(overview.center ?? [.5, .5]),
      ] };
    } else if (view) {
      const relative = view.position.map((v, i) => v - view.target[i]);
      const length = Math.max(1e-12, Math.hypot(...relative));
      const lens = view.projection === 'perspective'
        ? [view.verticalFov / 90, ...(view.center ?? [.5, .5])]
        : [Math.log(Math.max(1e-12, view.bounds.right - view.bounds.left)), .5, .5];
      pose = { domain: view.projection === 'perspective' ? 1 : 2, values: [
        ...relative.map(v => v / length), Math.log(length),
        ...(view.up ?? [0, 1, 0]), ...lens,
      ] };
    }
    if (!pose) return flying;
    const previous = exposurePose;
    const changed = !!previous && (previous.domain !== pose.domain
      || pose.values.some((value, i) => Math.abs(value - previous.values[i]) > .0001));
    if (changed || !previous) exposurePose = pose;
    return flying || changed;
  }

  function renderFrame(time: number, frameRequestedAt: number) {
    if (!destination || !sharedShadersReady || pendingPresentation) return;
    const profile = settings.performanceOverlay;
    const quality = settings.quality;
    const dispatchDelay = profile ? Math.max(0, performance.now() - frameRequestedAt) : 0;
    const enteringGalaxy = destination === 'galaxy';
    // A compositor fence can arrive two callbacks after submission.
    // Preserve the existing local-view allowance and use it during
    // high-refresh navigation too, rather than losing every third frame.
    const dispatchInterval = lastDispatchTime === undefined ? Infinity : time - lastDispatchTime;
    lastDispatchTime = time;
    const highRefreshObservation = (!enteringGalaxy && progress === 1)
      || (dispatchInterval > 0 && dispatchInterval <= 12);
    const admission = executor.admit(time, highRefreshObservation);
    if (!admission) {
      // Keep the newest camera input pending until the GPU can accept a frame.
      invalidate();
      return;
    }
    // Do not force optional work into an already saturated GPU queue.
    const { allowBackground } = admission;
    let slowPlayback = false;
    if (!enteringGalaxy && updateSystem && (systemShadersReady || !local)) {
      const update = updateSystem;
      updateSystem = undefined;
      slowPlayback = update.slowPlayback;
      update.draw(time);
    }
    const end = enteringGalaxy ? 0 : 1;
    if (enteringGalaxy ? !galaxy : !local || sceneSystem !== destination) return;

    // Galaxy coordinates are in light-years. The local camera stays in system units
    // so its clip planes retain enough precision for surfaces and atmospheres.
    const canFly = !motion.matches && galaxy && local && sceneSystem;
    // GPU backpressure may drop presentations, not elapsed flight time.
    // The readiness gate below deliberately pauses a flight before showing
    // incomplete optical resources; visibility changes reset previousTime.
    const delta = previousTime === undefined ? 0 : time - previousTime;
    const nextProgress = progress === undefined || !canFly ? end
      : advanceScaleProgress(progress, end, delta, scaleFlightDuration);
    resizeViewport();
    const state = currentFrame;
    state.resolve(time, nextProgress, width, height, galaxy, local, sceneSystem?.position);
    if (!systemShadersReady && state.drawSystem) {
      // The sky-only flight can run while prepared destination data is loaded.
      // Do not render a planet before its complete column texture is present.
      previousTime = undefined;
      return;
    }
    progress = nextProgress;
    previousTime = progress === end ? undefined : time;
    setFlying(progress !== end);
    const cameraMoving = exposureCameraMoving(state.overview, state.view);
    const timing = profile ? profiler.begin(time) : undefined;
    const { info } = renderer;
    if (profile) {
      info.autoReset = false;
      info.reset();
    }
    const started = profile ? performance.now() : 0;
    let reusedCapture = false;
    try {
      resizeBuffer(quality.renderScale);
      // One camera and one radiance policy across all spatial scales.
      policy.setMode(settings.exposureMode);
      state.configure(quality, localSceneRevision, !constrained && !sceneSystem?.blackHole
        && hdr.samplesFor(canvas.width, canvas.height) > 0);
      hdr.configure(settings, state.timeMs, cameraMoving, state.galaxyWeight);
      let postStarted = 0, sceneDrawCalls = 0;
      executor.execute({
        capture() { reusedCapture = drawScene(state); },
        present() {
          postStarted = profile ? performance.now() : 0;
          sceneDrawCalls = profile ? info.render.calls : 0;
          timing?.beginPost();
          if (hdr.present(state.bloom, state.timeMs, invalidate, state.meteringCenter, reusedCapture)) invalidate();
        },
        annotations() {
          // Display-space guides are excluded from HDR, metering and bloom.
          if (state.drawSystem && state.view
            && systemLayer.drawAnnotations(state.view, state.hours, state.timeMs)) invalidate();
        },
        resources() {
          // Optional work cannot run ahead of the visible image.
          if (state.drawSystem && !enteringGalaxy) systemLayer.serviceBackground(allowBackground);
        },
      });
      if (profile) {
        const postEnded = performance.now();
        const camera = state.view;
        const interval = performanceFrame && time - performanceFrame.frameTime;
        if (!performanceFrame || performanceFrame.realtimePlayback !== slowPlayback
          || frameRequestedAt - performanceFrame.frameTime >= frameHistoryIdleGap) {
          frameHistory.length = 0;
        } else if (interval !== undefined && interval > 0) {
          frameHistory.push({ time, interval });
          if (frameHistory.length > frameHistoryLimit) frameHistory.shift();
        }
        performanceFrame = {
          frameTime: time, interval,
          exposure: hdr.exposureDiagnostics,
          reusedCapture,
          cpuScene: postStarted - started, cpuPost: postEnded - postStarted, dispatchDelay,
          sceneDrawCalls, postDrawCalls: info.render.calls - sceneDrawCalls,
          triangles: info.render.triangles, points: info.render.points,
          textures: info.memory.textures, geometries: info.memory.geometries,
          width: canvas.width, height: canvas.height, pixelRatio: density, samples: hdr.samples,
          nativeWidth: Math.max(1, Math.floor(width * nativeDensity)),
          nativeHeight: Math.max(1, Math.floor(height * nativeDensity)),
          renderScale: quality.renderScale,
          appliedScale: Math.round(density / nativeDensity * 100),
          atmosphereDetail: progress === 0 ? undefined : state.atmosphereDetail,
          bloomTargetBytes: hdr.bloomTargetBytes,
          galaxyVolumeTargetBytes: progress === 0 ? galaxyLayer.volumeTargetBytes : undefined,
          galaxyVolumeSize: progress === 0 ? galaxyLayer.volumeSize : undefined,
          galaxyVolumeBudget: progress === 0 ? state.volumeBudget : undefined,
          galaxyVolumeSamples: progress === 0 ? galaxyLayer.volumeSampleCount : undefined,
          galaxyVolumeReprojection: progress === 0 ? galaxyLayer.volumeReprojection : undefined,
          galaxyVolumeTranslatedReprojection: progress === 0 ? galaxyLayer.volumeTranslatedReprojection : undefined,
          galaxyVolumeCheckerboard: progress === 0 ? galaxyLayer.volumeCheckerboard : undefined,
          galaxyVolumeSupportUpscale: progress === 0 ? galaxyLayer.volumeSupportUpscale : undefined,
          galaxySubmittedStars: progress === 0 ? galaxyLayer.submittedStars : undefined,
          galaxyTotalStars: progress === 0 ? galaxyLayer.totalStars : undefined,
          flying, realtimePlayback: slowPlayback,
          cameraDistance: camera ? Math.hypot(
            camera.position[0] - camera.target[0], camera.position[1] - camera.target[1], camera.position[2] - camera.target[2],
          ) : undefined,
        };
      }
    } finally {
      if (profile) info.autoReset = true;
      timing?.end();
    }

    if (gl.isContextLost()) return;
    if (shaderFailed) throw new Error('A WebGL shader failed to compile or link');
    if (framesUntilCheck-- <= 0) {
      framesUntilCheck = frameCheckInterval;
      const error = gl.getError();
      if (!constrained && (error === gl.OUT_OF_MEMORY || error === gl.INVALID_FRAMEBUFFER_OPERATION)) {
        reduceResourceUse();
        // Discard errors from the abandoned frame before checking the smaller targets.
        for (let i = 0; i < 4 && gl.getError() !== gl.NO_ERROR; i++) { /* drain */ }
        invalidate();
        return;
      }
      if (error !== gl.NO_ERROR) throw new Error(`WebGL frame failed (${error})`);
    }
    executor.submit(profile);
    if (progress === end && presented !== destination) {
      const target = destination;
      if (startupFrameComplete) {
        presented = target;
        events.onFrame(target);
      } else {
        // Keep the overlay until the actual HDR scene has finished on the GPU.
        const token = {};
        const revision = contextRevision;
        pendingPresentation = token;
        const current = () => !disposed && !failed && !contextLost && !gl.isContextLost()
          && contextRevision === revision && pendingPresentation === token && destination === target;
        void waitForStartupGpu(gl, current).then(completed => {
          if (!current()) return;
          pendingPresentation = undefined;
          if (!completed) { reportRenderError(new Error('First GPU frame could not be confirmed')); return; }
          startupFrameComplete = true;
          presented = target;
          events.onFrame(target);
          invalidate();
        }).catch(error => {
          if (current()) { pendingPresentation = undefined; reportRenderError(error); }
        });
      }
    }
    if (progress === end && recoveryPending) {
      recoveryPending = false;
      try {
        sessionStorage.removeItem(recoveryPendingKey);
      } catch { /* Rendering can continue when storage is unavailable. */ }
    }
    if (progress !== end) invalidate();
  }

  function drawScene(state: RenderFrame): boolean {
    const { progress, overview, flight, view, revision } = state;
    if (progress === 0 && overview) {
      systemLayer.suspendTextureWork();
      localCapture = undefined;
      const previous = galaxyCapture;
      const last = previous?.frame;
      const sameCapture = previous && last
        && previous.width === canvas.width && previous.height === canvas.height
        && previous.density === density && previous.radianceScale === hdr.radianceScale.value
        && previous.skyGain === policy.skyGain.value && previous.pointGain === policy.pointGain.value
        && sameGalaxyFrame(last, overview);
      if (sameCapture) return true;
      galaxyCapture = undefined;
      // The opaque sky pass overwrites every color pixel; both galaxy
      // materials disable depth writes/tests. Do not clear unused buffers.
      hdr.begin(canvas.width, canvas.height, false);
      galaxyLayer.draw(overview, density, true, state.volumeBudget, !startupFrameComplete);
      galaxyCapture = { frame: overview, width: canvas.width, height: canvas.height, density,
        radianceScale: hdr.radianceScale.value, skyGain: policy.skyGain.value, pointGain: policy.pointGain.value };
      return false;
    }
    galaxyCapture = undefined;
    if (view && sceneSystem) {
      // The capture revision includes all scene/asset changes. Manual and
      // artistic HDR modes can reuse an unchanged capture just like auto.
      const canReuse = progress === 1 && !flying;
      const last = localCapture;
      if (canReuse && last && last.revision === revision
        && last.width === canvas.width && last.height === canvas.height && last.density === density
        && last.radianceScale === hdr.radianceScale.value) return true;
      localCapture = undefined;
      const system = sceneSystem;
      const sky = flight?.sky ?? systemGalaxyFrame(view, system.position, width, height, flying);
      if (flying) {
        const { marker, focal } = flight ?? {};
        let destinationMarker: FlightMarker | undefined;
        if (marker && focal) {
          const arrival = smoothStep(Math.max(0, (progress - .75) / .25));
          const apparentRadius = stellarRadius * focal / marker.depth;
          const diskBlend = smoothStep(clamp((apparentRadius - 1.25) / 2, 0, 1));
          const opacity = (1 - arrival) * (system.blackHole ? 1 : 1 - diskBlend);
          destinationMarker = { x: marker.x, y: marker.y, opacity, ringOpacity: .65 * (1 - arrival) };
        }
        events.onGalaxyFlight({ sky, system, progress, marker: destinationMarker });
      }
      const drawSky = () => {
        galaxyLayer.draw(sky, density, false,
          state.volumeBudget,
          !startupFrameComplete && !flying, !flying);
      };
      if (state.drawSystem) {
        systemLayer.draw(view, state.hours, system.position, () => {
          begin(state.multisample);
          if (!system.blackHole) drawSky();
        }, state.atmosphereDetail, state.cloudDetail, !state.multisample, state.atmosphereDetail, false, true);
      } else {
        begin();
        drawSky();
      }
      // Record the pre-draw revision: an invalidateScene() during a draw
      // schedules a new capture, not a reuse of partially upgraded assets.
      if (canReuse) localCapture = { revision, width: canvas.width, height: canvas.height,
        density, radianceScale: hdr.radianceScale.value };
    }
    return false;
  }

  const observer = new ResizeObserver(invalidate);
  observer.observe(canvas);
  // CSS layout may stay identical when moving between monitors.
  function watchDensity() {
    window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`).addEventListener('change', () => {
      watchDensity();
      invalidate();
    }, { once: true, signal });
  }
  watchDensity();
  // Some mobile viewport changes dispatch resize without a resolution
  // media-query event, even when the canvas CSS box stays fixed.
  window.addEventListener('resize', () => {
    if (nativeDensity !== window.devicePixelRatio) invalidate();
  }, { signal });
  motion.addEventListener('change', invalidate, { signal });
  document.addEventListener('visibilitychange', () => {
    previousTime = lastDispatchTime = undefined;
    if (document.hidden) {
      systemLayer.suspendTextureWork();
      localCapture = undefined;
      executor.reset(contextLost);
      performanceFrame = undefined;
      profiler.reset(contextLost);
      cancelAnimationFrame(frame);
      frame = 0;
    } else invalidate();
  }, { signal });
  canvas.addEventListener('webglcontextlost', event => {
    event.preventDefault();
    const { statusMessage } = event as WebGLContextEvent;
    contextLost = true;
    performanceFrame = undefined;
    contextRevision++;
    pendingPresentation = undefined;
    startupFrameComplete = false;
    const diagnostics: ContextLossDiagnostics = {
      status: statusMessage,
      destination: typeof destination === 'string' ? destination : destination?.id,
      buffer: [canvas.width, canvas.height],
      textures: renderer.info.memory.textures,
      geometries: renderer.info.memory.geometries,
      compatibilityMode: compatibilityMode || constrained,
    };
    console.warn('WebGL context lost', diagnostics);
    reduceResourceUse();
    // Dispose while the context is lost so Three.js detaches the disposal listeners
    // that hold its old WebGL handles. The CPU data can be uploaded after restoration.
    galaxyLayer.dispose();
    systemLayer.releaseGraphics();
    hdr.dispose();
    cancelAnimationFrame(frame);
    frame = 0;
    progress = undefined;
    previousTime = undefined;
    setFlying(false);
    events.onContextLost(diagnostics);
  }, { signal });
  canvas.addEventListener('webglcontextrestored', () => {
    contextLost = false;
    bufferLimits = readBufferLimits();
    profiler.reset();
    gpuRenderer = undefined;
    startupReady = sharedShadersReady = systemShadersReady = false;
    failed = false;
    shaderFailed = false;
    presented = null;
    framesUntilCheck = 0;
    events.onContextRestored();
    try {
      prepareStartup();
      invalidate();
    } catch (error) {
      reportRenderError(error);
    }
  }, { signal });

  prepareStartup();

  return {
    setGraphicsSettings(next: GraphicsSettings) {
      if (settings === next) return;
      const change = captureChange(settings, next);
      if (change === 'both') galaxyCapture = undefined;
      if (change !== 'none') localCapture = undefined;
      settings = next;
      executor.resetMetrics();
      profiler.reset(contextLost);
      performanceFrame = undefined;
      invalidate();
    },
    getTextureLodDiagnostics() { return systemLayer.textureLodDiagnostics; },
    getPerformanceSnapshot() {
      if (!performanceFrame || contextLost || failed) return undefined;
      if (gpuRenderer === undefined) {
        const info = gl.getExtension('WEBGL_debug_renderer_info');
        gpuRenderer = gl.getParameter(info?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER) as string;
      }
      const cutoff = performanceFrame.frameTime - frameHistoryWindow;
      const intervals = frameHistory.filter(frame => frame.time > cutoff)
        .map(frame => frame.interval).sort((a, b) => a - b);
      const cadence = intervals.length >= 5 ? {
        count: intervals.length,
        average: intervals.reduce((sum, interval) => sum + interval, 0) / intervals.length,
        p95: intervals[Math.ceil(intervals.length * .95) - 1],
        peak: intervals[intervals.length - 1],
      } : undefined;
      return { ...performanceFrame, cadence, gpu: profiler.getGpuTiming(), completion: executor.snapshot(), renderer: gpuRenderer };
    },
    setDestination(next: SpaceDestination) {
      if (destination === next) return;
      destination = next;
      if (!next || next === 'galaxy') systemLayer.suspendTextureWork();
      pendingPresentation = undefined;
      galaxyCapture = localCapture = undefined;
      executor.resetMetrics();
      performanceFrame = undefined;
      if (next && settings.performanceOverlay) profiler.reset(contextLost);
      if (!next) {
        profiler.reset(contextLost);
        hdr.releaseTargets();
        presented = null;
        progress = undefined;
        previousTime = undefined;
        setFlying(false);
      }
      invalidate();
    },
    setGalaxy(next: GalaxyFrame) {
      if (galaxy && sameGalaxyFrame(galaxy, next)) return;
      galaxy = extractGalaxySnapshot(next);
      invalidate();
    },
    setSystem(system: StarSystem, world: SpaceScene) {
      const input = new SceneInput(world);
      localCapture = undefined;
      localSceneRevision++;
      sceneSystem = system;
      stellarRadius = Math.max(0, ...(world.lights ?? []).map(light => light.radius));
      local = undefined;
      sceneInput = input;
      systemShadersReady = false;
      prepareSystem();
      invalidate();
    },
    setPlanetPosition(id: string, position: Vec3) {
      if (!sceneInput?.setPosition(id, position)) return;
      if (systemShadersReady) systemLayer.setPlanetPosition(id, position);
      localSceneRevision++;
    },
    setMeshPose(id: string, pose: MeshPose) {
      const next = sceneInput?.setMeshPose(id, pose);
      if (!next) return;
      if (systemShadersReady) systemLayer.setMeshPose(id,next);
      invalidateScene();
    },
    // Metric body-fixed point sweep against the active terrain snapshot.
    sweepTerrainBodyFixed(id:string,from:Vec3,to:Vec3){
      if(!systemShadersReady||contextLost||failed||disposed||!destination||destination==='galaxy'||destination.id!==sceneSystem?.id||flying)return {status:'unavailable' as const};
      return systemLayer.sweepTerrainBodyFixed(id,from,to);
    },
    // Query the currently active displaced terrain, not the reference sphere.
    queryTerrainContact(id:string,position:Vec3,offsetMeters:Vec3=[0,0,0]){
      if(!systemShadersReady||contextLost||failed||disposed||!destination||destination==='galaxy'||destination.id!==sceneSystem?.id||flying)return;
      return systemLayer.queryTerrainContact(id,position,offsetMeters);
    },
    prioritizePlanetTexture: systemLayer.prioritizePlanetTexture,
    showOrbits: systemLayer.showOrbits,
    project: systemLayer.project,
    requestSystemUpdate(draw: FrameRequestCallback, slowPlayback = false) {
      updateSystem = { draw, slowPlayback };
      invalidate();
    },
    cancelSystemUpdate(update: FrameRequestCallback) {
      if (updateSystem?.draw === update) updateSystem = undefined;
    },
    setCamera(camera: SpaceCamera, hours: number) {
      resizeViewport();
      const snapshot = local && sameSpaceCamera(local.camera, camera) ? local.camera : extractCameraSnapshot(camera);
      systemLayer.prepareCamera(snapshot);
      if (local?.camera === snapshot && local.hours === hours) return;
      localSceneRevision++;
      local = { camera: snapshot, hours };
    },
    dispose() {
      disposed = true;
      contextRevision++;
      cancelAnimationFrame(frame);
      observer.disconnect();
      listeners.abort();
      executor.reset(contextLost);
      profiler.reset(contextLost);
      systemLayer.dispose();
      startupAssets.dispose();
      galaxyLayer.dispose();
      hdr.dispose();
      renderer.dispose();
      if (!contextLost && !canvas.isConnected) renderer.forceContextLoss();
    },
  };
}

export type SpaceRenderer = ReturnType<typeof createSpaceRenderer>;
