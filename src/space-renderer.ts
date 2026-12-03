import { Color, Vector3, WebGLRenderer } from 'three';
import { smoothStep } from './camera-motion';
import { createFrameQuality } from './frame-quality';
import { createGalaxyLayer, systemGalaxyVolumeBrightness } from './galaxy-layer';
import { fitGalaxyFrame, type GalaxyFrame } from './galaxy-camera';
import { sampleScaleFlight, systemGalaxyFrame } from './scale-flight';
import type { StarSystem } from './galaxy';
import { clamp } from './planets';
import { createHdrPipeline } from './hdr-pipeline';
import type { SpaceCamera, SpaceScene } from './space-scene';
import { createSystemLayer } from './system-layer';

const scaleFlightDuration = 1800;

export type SpaceDestination = 'galaxy' | StarSystem | null;
const galaxyOverviewBrightness = 1.5;

interface FlightMarker {
  x: number;
  y: number;
  opacity: number;
  ringOpacity: number;
}

export function createSpaceRenderer(canvas: HTMLCanvasElement, events: {
  onFlight: (flying: boolean) => void;
  onFlightMarker: (marker?: FlightMarker) => void;
  onFrame: (scene: NonNullable<SpaceDestination>) => void;
  onError: (error: unknown) => void;
}) {
  const renderer = new WebGLRenderer({
    canvas, alpha: false, antialias: false, premultipliedAlpha: false, powerPreference: 'high-performance',
  });
  renderer.autoClear = false;
  const gl = renderer.getContext() as WebGL2RenderingContext;
  let shaderFailed = false;
  renderer.debug.onShaderError = () => { shaderFailed = true; };
  const hdr = createHdrPipeline(renderer);
  const background = new Color(0x080b17).multiplyScalar(hdr.radianceScale.value);
  const galaxyLayer = createGalaxyLayer(renderer, hdr.radianceScale);
  const systemLayer = createSystemLayer(renderer, hdr.radianceScale, galaxyLayer.drawPanorama, invalidate);
  const quality = createFrameQuality(gl, () => !frame);
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const listeners = new AbortController();
  const { signal } = listeners;
  let destination: SpaceDestination = null;
  let sceneSystem: StarSystem | undefined;
  let stellarRadius = 0;
  let galaxy: GalaxyFrame | undefined;
  let local: { camera: SpaceCamera; hours: number } | undefined;
  let progress: number | undefined;
  let previousTime: number | undefined;
  let flying = false;
  let contextLost = false;
  let failed = false;
  let presented: SpaceDestination = null;
  let verifyFrame = true;
  const parallelShaders = renderer.extensions.has('KHR_parallel_shader_compile');
  let contextRevision = 0;
  let systemRevision = 0;
  let sharedShadersReady = !parallelShaders;
  let systemShadersReady = !parallelShaders;
  let frame = 0;
  let frameFence: WebGLSync | null = null;
  let updateSystem: FrameRequestCallback | undefined;
  let width = 0, height = 0, density = 0;

  function invalidate() {
    if (destination && !failed && !contextLost && !document.hidden && !frame) {
      frame = requestAnimationFrame(draw);
    }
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

  function resizeBuffer(detail: number) {
    const fullBudget = flying ? 700_000 : progress === 1 && !sceneSystem?.blackHole ? 2_250_000 : 1_450_000;
    const budget = fullBudget * detail * detail;
    const nextDensity = Math.min(window.devicePixelRatio || 1, 1.5 * detail, Math.sqrt(budget / (width * height)));
    if (density === nextDensity && canvas.width === Math.floor(width * density)
      && canvas.height === Math.floor(height * density)) return;
    density = nextDensity;
    renderer.setDrawingBufferSize(width, height, density);
  }

  function begin(emission?: Vector3, multisample = true) {
    hdr.begin(canvas.width, canvas.height, emission, multisample);
    renderer.setClearColor(background, 0);
    renderer.clear();
  }

  function reportRenderError(error: unknown) {
    if (gl.isContextLost()) return;
    failed = true;
    cancelAnimationFrame(frame);
    frame = 0;
    setFlying(false);
    events.onError(error);
  }

  function waitForShaders(work: Promise<unknown>, ready: () => void) {
    const revision = contextRevision;
    void work.then(() => {
      if (revision !== contextRevision) return;
      ready();
      invalidate();
    }).catch(error => {
      if (revision === contextRevision) reportRenderError(error);
    });
  }

  function prepareSharedShaders() {
    if (!parallelShaders) return;
    sharedShadersReady = false;
    waitForShaders(Promise.all([hdr.prepareShaders(), hdr.prepareCaptureShaders(galaxyLayer.prepareShaders)]),
      () => { sharedShadersReady = true; });
  }

  function prepareSystemShaders() {
    if (!parallelShaders || contextLost) return;
    systemShadersReady = false;
    const revision = ++systemRevision;
    waitForShaders(hdr.prepareCaptureShaders(systemLayer.prepareShaders), () => {
      if (revision === systemRevision) systemShadersReady = true;
    });
  }

  function draw(time: number) {
    frame = 0;
    try {
      renderFrame(time);
    } catch (error) {
      reportRenderError(error);
    }
  }

  function renderFrame(time: number) {
    if (!destination || !sharedShadersReady) return;
    if (frameFence) {
      const status = gl.clientWaitSync(frameFence, 0, 0);
      if (status === gl.TIMEOUT_EXPIRED) {
        // Leave the browser responsive while the GPU finishes the previous frame.
        invalidate();
        return;
      }
      gl.deleteSync(frameFence);
      frameFence = null;
      if (status === gl.WAIT_FAILED) throw new Error('Could not wait for the WebGL frame');
    }
    const enteringGalaxy = destination === 'galaxy';
    if (!enteringGalaxy && updateSystem && (systemShadersReady || !local)) {
      const update = updateSystem;
      updateSystem = undefined;
      update(time);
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
    if (!systemShadersReady && (!enteringGalaxy || nextProgress !== 0)) {
      // Keep the last presented frame until the whole flight can render without a pause.
      previousTime = undefined;
      return;
    }
    progress = nextProgress;
    previousTime = progress === end ? undefined : time;
    setFlying(progress !== end);
    const timing = quality.begin(time);
    try {
      resizeBuffer(timing.detail);
      drawScene(flying ? Math.min(timing.detail, .48) : timing.detail, overview, sample);
      hdr.present();
    } finally {
      timing.end();
    }

    if (gl.isContextLost()) return;
    if (shaderFailed) throw new Error('A WebGL shader failed to compile or link');
    if (verifyFrame) {
      verifyFrame = false;
      const error = gl.getError();
      if (error !== gl.NO_ERROR) throw new Error(`WebGL frame failed (${error})`);
    }
    frameFence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    if (progress === end && presented !== destination) {
      presented = destination;
      events.onFrame(destination);
    }
    if (progress !== end) invalidate();
  }

  function drawScene(detail: number, overview?: GalaxyFrame, flight?: ReturnType<typeof sampleScaleFlight>) {
    if (progress === 0 && overview) {
      begin(undefined, false);
      galaxyLayer.draw(overview, density, galaxyOverviewBrightness, true);
    } else if (local && sceneSystem) {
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
      // Finish dimming before the black hole switches to its baked sky.
      const skyFade = sample.drawSystem ? 1 : smoothStep(Math.min(1, (progress ?? 1) * 2));
      const skyBrightness = galaxyOverviewBrightness
        + (systemGalaxyVolumeBrightness - galaxyOverviewBrightness) * skyFade;
      const drawSky = () => {
        const sky = systemGalaxyFrame(sample.view, system.position, width, height);
        galaxyLayer.draw(sky, density, skyBrightness);
      };
      if (sample.drawSystem) {
        systemLayer.draw(sample.view, hours, system.position, emission => {
          begin(emission, detail >= .84 && !flying && !system.blackHole);
          if (!system.blackHole) drawSky();
        }, detail);
      } else {
        begin(undefined, false);
        drawSky();
      }
    }
  }

  const observer = new ResizeObserver(invalidate);
  observer.observe(canvas);
  motion.addEventListener('change', invalidate, { signal });
  document.addEventListener('visibilitychange', () => {
    previousTime = undefined;
    if (document.hidden) {
      quality.reset(contextLost);
      cancelAnimationFrame(frame);
      frame = 0;
    } else invalidate();
  }, { signal });
  canvas.addEventListener('webglcontextlost', event => {
    event.preventDefault();
    contextLost = true;
    frameFence = null;
    quality.reset(true);
    contextRevision++;
    cancelAnimationFrame(frame);
    frame = 0;
    progress = undefined;
    previousTime = undefined;
    setFlying(false);
  }, { signal });
  canvas.addEventListener('webglcontextrestored', () => {
    contextLost = false;
    quality.reset();
    failed = false;
    shaderFailed = false;
    presented = null;
    verifyFrame = true;
    galaxyLayer.invalidate();
    try {
      prepareSharedShaders();
      if (sceneSystem) prepareSystemShaders();
      invalidate();
    } catch (error) {
      reportRenderError(error);
    }
  }, { signal });

  prepareSharedShaders();

  return {
    setDestination(next: SpaceDestination) {
      if (destination === next) return;
      destination = next;
      if (!next) {
        quality.reset(contextLost);
        presented = null;
        progress = undefined;
        previousTime = undefined;
        setFlying(false);
      }
      invalidate();
    },
    setGalaxy(next: GalaxyFrame) {
      galaxy = next;
      invalidate();
    },
    setSystem(system: StarSystem, world: SpaceScene) {
      sceneSystem = system;
      stellarRadius = Math.max(0, ...(world.lights ?? []).map(light => light.radius));
      local = undefined;
      systemLayer.setScene(world);
      prepareSystemShaders();
    },
    setPlanetPosition: systemLayer.setPlanetPosition,
    prioritizePlanetTexture: systemLayer.prioritizePlanetTexture,
    showOrbits: systemLayer.showOrbits,
    project: systemLayer.project,
    requestSystemUpdate(update: FrameRequestCallback) {
      updateSystem = update;
      invalidate();
    },
    cancelSystemUpdate(update: FrameRequestCallback) {
      if (updateSystem === update) updateSystem = undefined;
    },
    setCamera(camera: SpaceCamera, hours: number) {
      resizeViewport();
      systemLayer.prepareCamera(camera);
      local = { camera, hours };
    },
    dispose() {
      contextRevision++;
      cancelAnimationFrame(frame);
      observer.disconnect();
      listeners.abort();
      quality.reset(contextLost);
      if (frameFence && !contextLost) gl.deleteSync(frameFence);
      systemLayer.dispose();
      galaxyLayer.dispose();
      hdr.dispose();
      renderer.dispose();
    },
  };
}

export type SpaceRenderer = ReturnType<typeof createSpaceRenderer>;
