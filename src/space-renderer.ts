import { Color, Vector3, WebGLRenderer } from 'three';
import { smoothStep } from './camera-motion';
import { createFrameQuality } from './frame-quality';
import { createFrameCompletion } from './frame-completion';
import { createGalaxyLayer } from './galaxy-layer';
import { fitGalaxyFrame, type GalaxyFrame } from './galaxy-camera';
import { sampleScaleFlight, systemGalaxyFrame } from './scale-flight';
import { systems, type StarSystem } from './galaxy';
import { clamp, planetAppearance, type Planet } from './planets';
import { textureWidth } from './terrain';
import { createStartupAssets, type StartupProgress } from './startup-assets';
import { createStartupStep, nextStartupPaint, waitForStartupGpu } from './startup-scheduler';
import { atmosphereDetails, defaultGraphicsSettings, type GraphicsSettings } from './graphics-settings';
import { createHdrPipeline } from './hdr-pipeline';
import { createRadiancePolicy } from './radiance-policy';
import type { SpaceCamera, SpaceScene, Vec3 } from './space-scene';
import { createSystemLayer } from './system-layer';
import { sameSpaceCamera, snapshotSpaceCamera } from './space-camera-cache';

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

export function createSpaceRenderer(canvas: HTMLCanvasElement, events: {
  onStartup: (progress: StartupProgress) => void;
  onFlight: (flying: boolean) => void;
  onFlightMarker: (marker?: FlightMarker) => void;
  onFrame: (scene: NonNullable<SpaceDestination>) => void;
  onContextLost: (diagnostics: ContextLossDiagnostics) => void;
  onContextRestored: () => void;
  onError: (error: unknown) => void;
}, initialPlanet?: Planet) {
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
  const background = new Color(0x000000);
  const policy = createRadiancePolicy();
  const galaxyLayer = createGalaxyLayer(renderer, hdr.radianceScale, policy.skyGain, policy.pointGain);
  const startupAssets = createStartupAssets();
  let localSceneRevision = 0;
  const systemLayer = createSystemLayer(renderer, hdr.radianceScale, policy, galaxyLayer.drawPanorama, invalidateScene, startupAssets, galaxyLayer.lensedStars);
  const quality = createFrameQuality(gl, coarsePointer);
  const completion = createFrameCompletion(gl);
  if (recoveryPending) {
    quality.reset(false, true);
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
    density: number; radianceScale: number; skyGain: number; pointGain: number;
    pixelBudget: number } | undefined;
  let localCapture: { revision: number; width: number; height: number; density: number;
    radianceScale: number; detail: number; settled: boolean } | undefined;
  const galaxySettleDelay = 160;
  let galaxyMotionAt = -Infinity;
  let galaxySettleTimer: ReturnType<typeof setTimeout> | undefined;
  let local: { camera: SpaceCamera; hours: number } | undefined;
  let progress: number | undefined;
  let previousTime: number | undefined;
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
  let pendingWorld: SpaceScene | undefined;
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
  let observationMotionAt = -Infinity;
  let observationSettleTimer: ReturnType<typeof setTimeout> | undefined;
  const observationSettleDelay = 180;
  let performanceFrame: RenderPerformance | undefined;
  const frameHistory: { time: number; interval: number }[] = [];
  let gpuRenderer: string | undefined;

  function invalidate() {
    if (destination && !failed && !contextLost && !document.hidden && !frame) {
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

  function cancelGalaxySettle() {
    if (galaxySettleTimer !== undefined) clearTimeout(galaxySettleTimer);
    galaxySettleTimer = undefined;
  }

  function cancelObservationSettle() {
    if (observationSettleTimer !== undefined) clearTimeout(observationSettleTimer);
    observationSettleTimer = undefined;
    observationMotionAt = -Infinity;
  }

  function scheduleObservationSettle() {
    if (observationSettleTimer !== undefined) return;
    const remaining = observationSettleDelay - (performance.now() - observationMotionAt);
    observationSettleTimer = setTimeout(() => {
      observationSettleTimer = undefined;
      if (performance.now() - observationMotionAt < observationSettleDelay) scheduleObservationSettle();
      else invalidate();
    }, Math.max(1, remaining));
  }

  function sameGalaxyFrame(a: GalaxyFrame, b: GalaxyFrame) {
    return a.width === b.width && a.height === b.height && a.verticalFov === b.verticalFov
      && (a.center?.[0] ?? .5) === (b.center?.[0] ?? .5)
      && (a.center?.[1] ?? .5) === (b.center?.[1] ?? .5)
      && a.position.every((value, i) => value === b.position[i])
      && a.forward.every((value, i) => value === b.forward[i])
      && a.up.every((value, i) => value === b.up[i]);
  }

  function galaxyPixelBudget(moving: boolean, detail: number) {
    if (settings.galaxyVolume === 'full') return 1_100_000;
    if (settings.galaxyVolume === 'fast') return 220000;
    if (!moving) return 1_100_000;
    // Keep the selected level discrete so render targets are not resized
    // every frame; adapt only the diffuse volume, never the sample grid.
    return detail <= .4 ? 110000 : detail <= .66 ? 220000 : 330000;
  }

  function setFlying(next: boolean) {
    if (flying === next) return;
    flying = next;
    if (!next) events.onFlightMarker();
    events.onFlight(next);
  }

  function resizeViewport() {
    const nextWidth = Math.max(1, canvas.clientWidth);
    const nextHeight = Math.max(1, canvas.clientHeight);
    if (width === nextWidth && height === nextHeight) return;
    width = nextWidth;
    height = nextHeight;
    systemLayer.resize(width, height);
  }

  function readBufferLimits() {
    const [maxWidth, maxHeight] = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array;
    const maxSize = Math.min(renderer.capabilities.maxTextureSize, gl.getParameter(gl.MAX_RENDERBUFFER_SIZE));
    return { width: Math.min(maxWidth, maxSize), height: Math.min(maxHeight, maxSize) };
  }

  function resizeBuffer(adaptiveScale = 1) {
    nativeDensity = window.devicePixelRatio || 1;
    const requestedDensity = nativeDensity * Math.min(settings.renderScale / 100, adaptiveScale);
    const nextDensity = Math.min(requestedDensity, bufferLimits.width / width, bufferLimits.height / height);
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
    quality.reset(contextLost, true);
    completion.reset(contextLost);
    systemLayer.reduceResourceUse();
    if (!contextLost) hdr.releaseTargets();
    framesUntilCheck = 0;
  }

  function begin(emission?: Vector3, multisample = true) {
    hdr.begin(canvas.width, canvas.height, emission, multisample && !constrained);
    renderer.setClearColor(background, 0);
    renderer.clear();
  }

  function reportRenderError(error: unknown) {
    if (gl.isContextLost()) return;
    failed = true;
    completion.reset();
    cancelAnimationFrame(frame);
    frame = 0;
    setFlying(false);
    events.onError(error);
  }

  const initialAppearance = initialPlanet ? planetAppearance(initialPlanet) : undefined;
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
    const world = pendingWorld;
    if (!world || !startupReady || contextLost || disposed) return;
    systemShadersReady = false;
    const revision = ++systemRevision;
    const context = contextRevision;
    const current = () => !disposed && !contextLost && !gl.isContextLost()
      && revision === systemRevision && context === contextRevision;
    const firstPlanet = !startupFrameComplete && initialPlanet && world.planets.some(p => p.id === initialPlanet.id)
      ? initialPlanet.id : undefined;
    void systemLayer.setScene(world, firstPlanet).then(async () => {
      if (!current()) return;
      if (firstPlanet) {
        const step = createStartupStep(nextStartupPaint, current);
        await systemLayer.prepareInitialHorizon(firstPlanet, work => step(async () => {
          work();
          await waitForStartupGpu(gl, current);
        }));
      }
      if (!current()) return;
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
    const captureStep = (work: () => Promise<unknown>) => step(() => hdr.prepareCaptureShaders(work));
    const gpuStep = (work: () => void) => step(async () => {
      work();
      await waitForStartupGpu(gl, isCurrent);
    });
    events.onStartup({ label: '공통 셰이더 사전 컴파일' });
    void (async () => {
      await step(() => hdr.prepareShaders());
      await galaxyLayer.prepareShaders(captureStep);
      await systemLayer.prepareCatalogueShaders(appearances, captureStep);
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
    const dispatchDelay = profile ? Math.max(0, performance.now() - frameRequestedAt) : 0;
    const enteringGalaxy = destination === 'galaxy';
    // At high refresh a compositor fence can arrive two callbacks after
    // submission. Leave one more slot for the current camera input.
    const highRefreshObservation = !enteringGalaxy && progress === 1 && settings.atmosphere === 'auto';
    if (!completion.canSubmitObservation(time, highRefreshObservation)) {
      // Keep the newest camera input pending until the GPU can accept a frame.
      invalidate();
      return;
    }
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
    // Leave enough frames for the camera handoff when a slow GPU stalls a frame.
    const delta = Math.min(80, time - (previousTime ?? time - 16));
    const nextProgress = progress === undefined || !canFly ? end
      : enteringGalaxy ? Math.max(end, progress - delta / scaleFlightDuration)
        : Math.min(end, progress + delta / scaleFlightDuration);
    resizeViewport();
    const overview = nextProgress !== 1 && galaxy ? fitGalaxyFrame(galaxy, width, height) : undefined;
    const sample = overview && nextProgress > 0 && local && sceneSystem
      ? sampleScaleFlight(overview, sceneSystem.position, local.camera, nextProgress) : undefined;
    if (!systemShadersReady && nextProgress !== 0 && (!sample || sample.drawSystem)) {
      // The sky-only flight can run while prepared destination data is loaded.
      // Do not render a planet before its complete column texture is present.
      previousTime = undefined;
      return;
    }
    progress = nextProgress;
    previousTime = progress === end ? undefined : time;
    setFlying(progress !== end);
    const cameraMoving = exposureCameraMoving(overview, sample?.view ?? local?.camera);
    if (!enteringGalaxy && !flying && cameraMoving) {
      observationMotionAt = performance.now();
      scheduleObservationSettle();
    }
    const observationSettled = !flying && performance.now() - observationMotionAt >= observationSettleDelay;
    const adaptiveResolution = !enteringGalaxy && !observationSettled && !flying
      && startupFrameComplete && settings.atmosphere === 'auto';
    const timing = quality.begin(time, frameRequestedAt, slowPlayback, profile, adaptiveResolution);
    const selectedDetail = settings.atmosphere === 'auto'
      ? Math.min(timing.detail, Math.max(.55, timing.renderScale)) : atmosphereDetails[settings.atmosphere];
    const detail = flying ? Math.min(selectedDetail, .48) : selectedDetail;
    const { info } = renderer;
    if (profile) {
      info.autoReset = false;
      info.reset();
    }
    const started = profile ? performance.now() : 0;
    let reusedCapture = false;
    try {
      resizeBuffer(timing.renderScale);
      // One camera and one radiance policy across all spatial scales.
      policy.setMode(settings.exposureMode);
      hdr.configure(settings, time, cameraMoving);
      const movingGalaxy = progress === 0 && (flying || performance.now() - galaxyMotionAt < galaxySettleDelay);
      const volumeBudget = galaxyPixelBudget(movingGalaxy, timing.detail);
      reusedCapture = drawScene(detail, overview, sample, volumeBudget, timing.renderScale, observationSettled);
      const postStarted = profile ? performance.now() : 0;
      const sceneDrawCalls = profile ? info.render.calls : 0;
      if (profile) timing.beginPost();
      const meteringView = sample?.view ?? local?.camera;
      const meteringCenter = progress === 0 ? overview?.center
        : meteringView?.projection === 'perspective' ? meteringView.center : undefined;
      if (hdr.present(settings.bloom, time, invalidate, meteringCenter, reusedCapture, timing.renderScale <= .6)) invalidate();
      // Annotations are display-space graphics, never part of the radiance
      // capture, exposure histogram or bloom extraction.
      if (progress !== 0 && local && (!sample || sample.drawSystem)) {
        systemLayer.drawAnnotations(sample?.view ?? local.camera);
      }
      if (profile) {
        const postEnded = performance.now();
        const camera = progress === 0 ? undefined : sample?.view ?? local?.camera;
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
          renderScale: settings.renderScale,
          appliedScale: Math.round(density / nativeDensity * 100),
          atmosphereDetail: progress === 0 ? undefined : sceneSystem?.blackHole ? detail : Math.max(.55, detail),
          bloomTargetBytes: hdr.bloomTargetBytes,
          galaxyVolumeTargetBytes: progress === 0 ? galaxyLayer.volumeTargetBytes : undefined,
          galaxyVolumeSize: progress === 0 ? galaxyLayer.volumeSize : undefined,
          galaxyVolumeBudget: progress === 0 ? volumeBudget : undefined,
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
      timing.end(reusedCapture);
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
    completion.submit(profile);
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

  function drawScene(detail: number, overview: GalaxyFrame | undefined,
    flight: ReturnType<typeof sampleScaleFlight> | undefined, volumeBudget: number,
    renderScale: number, observationSettled: boolean): boolean {
    if (progress === 0 && overview) {
      localCapture = undefined;
      const previous = galaxyCapture;
      const last = previous?.frame;
      const sameCapture = previous && last
        && previous.width === canvas.width && previous.height === canvas.height
        && previous.density === density && previous.radianceScale === hdr.radianceScale.value
        && previous.skyGain === policy.skyGain.value && previous.pointGain === policy.pointGain.value
        && previous.pixelBudget === volumeBudget && sameGalaxyFrame(last, overview);
      if (sameCapture) return true;
      galaxyCapture = undefined;
      // The opaque sky pass overwrites every color pixel; both galaxy
      // materials disable depth writes/tests. Do not clear unused buffers.
      hdr.begin(canvas.width, canvas.height, undefined, false);
      galaxyLayer.draw(overview, density, true, volumeBudget, !startupFrameComplete);
      galaxyCapture = { frame: overview, width: canvas.width, height: canvas.height, density,
        radianceScale: hdr.radianceScale.value, skyGain: policy.skyGain.value, pointGain: policy.pointGain.value,
        pixelBudget: volumeBudget };
      return false;
    }
    galaxyCapture = undefined;
    if (local && sceneSystem) {
      const revision = localSceneRevision;
      // The capture revision includes all scene/asset changes. Manual and
      // artistic HDR modes can reuse an unchanged capture just like auto.
      const canReuse = progress === 1 && !flying;
      const last = localCapture;
      if (canReuse && last && last.revision === revision
        && last.width === canvas.width && last.height === canvas.height && last.density === density
        && last.radianceScale === hdr.radianceScale.value && last.detail === detail && last.settled === observationSettled) return true;
      localCapture = undefined;
      const { camera, hours } = local;
      const system = sceneSystem;
      const sample = flight ?? { view: camera, drawSystem: true };
      if (flying) {
        const marker = sample.marker;
        if (marker && sample.focal) {
          const arrival = smoothStep(Math.max(0, ((progress ?? 1) - .75) / .25));
          const apparentRadius = stellarRadius * sample.focal / marker.depth;
          const diskBlend = smoothStep(clamp((apparentRadius - 1.25) / 2, 0, 1));
          const opacity = 1 - (system.blackHole ? arrival : diskBlend);
          events.onFlightMarker({ x: marker.x, y: marker.y, opacity, ringOpacity: .65 * (1 - arrival) });
        } else events.onFlightMarker();
      }
      const drawSky = () => {
        const sky = systemGalaxyFrame(sample.view, system.position, width, height, flying);
        galaxyLayer.draw(sky, density, false,
          settings.galaxyVolume === 'fast' || (flying && settings.galaxyVolume === 'auto') ? 110000 : 220000,
          !startupFrameComplete && !flying, !flying);
      };
      if (sample.drawSystem) {
        const multisample = !flying && !system.blackHole
          && (settings.antialias === 'on' || (settings.antialias === 'auto' && detail >= .82 && renderScale >= .9));
        systemLayer.draw(sample.view, hours, system.position, emission => {
          begin(emission, multisample);
          if (!system.blackHole) drawSky();
        }, detail, settings.cloudDetail, !multisample || constrained, observationSettled);
      } else {
        begin(undefined, false);
        drawSky();
      }
      // Record the pre-draw revision: an invalidateScene() during a draw
      // schedules a new capture, not a reuse of partially upgraded assets.
      if (canReuse) localCapture = { revision, width: canvas.width, height: canvas.height,
        density, radianceScale: hdr.radianceScale.value, detail, settled: observationSettled };
    }
    return false;
  }

  const observer = new ResizeObserver(invalidate);
  observer.observe(canvas);
  motion.addEventListener('change', invalidate, { signal });
  document.addEventListener('visibilitychange', () => {
    previousTime = undefined;
    if (document.hidden) {
      cancelGalaxySettle();
      cancelObservationSettle();
      galaxyMotionAt = -Infinity;
      completion.reset(contextLost);
      performanceFrame = undefined;
      quality.reset(contextLost);
      cancelAnimationFrame(frame);
      frame = 0;
    } else invalidate();
  }, { signal });
  canvas.addEventListener('webglcontextlost', event => {
    event.preventDefault();
    const { statusMessage } = event as WebGLContextEvent;
    contextLost = true;
    cancelGalaxySettle();
    cancelObservationSettle();
    galaxyMotionAt = -Infinity;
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
    quality.reset(false, constrained);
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
      settings = next;
      cancelGalaxySettle();
      galaxyMotionAt = -Infinity;
      galaxyCapture = localCapture = undefined;
      completion.resetMetrics();
      quality.reset(contextLost);
      performanceFrame = undefined;
      invalidate();
    },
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
      return { ...performanceFrame, cadence, gpu: quality.getGpuTiming(), completion: completion.snapshot(), renderer: gpuRenderer };
    },
    setDestination(next: SpaceDestination) {
      if (destination === next) return;
      destination = next;
      cancelObservationSettle();
      pendingPresentation = undefined;
      cancelGalaxySettle();
      galaxyMotionAt = -Infinity;
      galaxyCapture = localCapture = undefined;
      completion.resetMetrics();
      performanceFrame = undefined;
      if (next && settings.performanceOverlay) quality.reset(contextLost);
      if (!next) {
        quality.reset(contextLost);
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
      if (galaxy && destination === 'galaxy' && settings.galaxyVolume === 'auto') {
        galaxyMotionAt = performance.now();
        cancelGalaxySettle();
        // A final high-resolution redraw is required even in manual exposure
        // mode, where no exposure animation would otherwise request a frame.
        galaxySettleTimer = setTimeout(() => {
          galaxySettleTimer = undefined;
          galaxyMotionAt = -Infinity;
          invalidate();
        }, galaxySettleDelay);
      }
      galaxy = next;
      invalidate();
    },
    setSystem(system: StarSystem, world: SpaceScene) {
      localCapture = undefined;
      localSceneRevision++;
      sceneSystem = system;
      stellarRadius = Math.max(0, ...(world.lights ?? []).map(light => light.radius));
      local = undefined;
      pendingWorld = world;
      systemShadersReady = false;
      prepareSystem();
      invalidate();
    },
    setPlanetPosition(id: string, position: Vec3) {
      if (systemLayer.setPlanetPosition(id, position)) localSceneRevision++;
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
      if (local && local.hours === hours && sameSpaceCamera(local.camera, camera)) {
        systemLayer.prepareCamera(local.camera);
        return;
      }
      const snapshot = snapshotSpaceCamera(camera);
      systemLayer.prepareCamera(snapshot);
      localSceneRevision++;
      local = { camera: snapshot, hours };
    },
    dispose() {
      disposed = true;
      cancelGalaxySettle();
      cancelObservationSettle();
      contextRevision++;
      cancelAnimationFrame(frame);
      observer.disconnect();
      listeners.abort();
      completion.reset(contextLost);
      quality.reset(contextLost);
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
