import { Color, Vector3, WebGLRenderer } from 'three';
import { smoothStep, smootherStep } from './camera-motion';
import { createGalaxyLayer } from './galaxy-layer';
import { galaxyProjection, type GalaxyFrame } from './galaxy-visuals';
import type { StarSystem } from './galaxy';
import { createHdrPipeline } from './hdr-pipeline';
import { clamp } from './planets';
import type { SpaceCamera, SpaceScene } from './space-scene';
import { createSystemLayer } from './system-layer';

export type SpaceDestination = 'galaxy' | StarSystem | null;

export function createSpaceRenderer(canvas: HTMLCanvasElement, events: {
  onFlight: (flying: boolean) => void;
  onFrame: () => void;
  onError: (error: unknown) => void;
}) {
  const renderer = new WebGLRenderer({
    canvas, alpha: false, antialias: false, premultipliedAlpha: false, powerPreference: 'low-power',
  });
  renderer.autoClear = false;
  let shaderFailed = false;
  renderer.debug.onShaderError = () => { shaderFailed = true; };
  const hdr = createHdrPipeline(renderer);
  const background = new Color(0x080b17).multiplyScalar(hdr.radianceScale.value);
  const galaxyLayer = createGalaxyLayer(renderer, hdr.radianceScale);
  const systemLayer = createSystemLayer(renderer, hdr.radianceScale);
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const listeners = new AbortController();
  const { signal } = listeners;
  let destination: SpaceDestination = null;
  let focus: StarSystem | undefined;
  let sceneSystem: StarSystem | undefined;
  let galaxy: GalaxyFrame | undefined;
  let local: { camera: SpaceCamera; hours: number } | undefined;
  let progress: number | undefined;
  let previousTime: number | undefined;
  let flying = false;
  let contextLost = false;
  let failed = false;
  let presented = false;
  let verifyFrame = true;
  let frame = 0;
  let updateSystem: FrameRequestCallback | undefined;
  let width = 0, height = 0, density = 0;

  function invalidate() {
    if (destination && !failed && !contextLost && !document.hidden && !frame) frame = requestAnimationFrame(draw);
  }

  function setFlying(next: boolean) {
    if (flying === next) return;
    flying = next;
    events.onFlight(next);
  }

  function resize() {
    const nextWidth = Math.max(1, canvas.clientWidth);
    const nextHeight = Math.max(1, canvas.clientHeight);
    const budget = progress === 1 && !sceneSystem?.blackHole ? 2_250_000 : 1_450_000;
    const nextDensity = Math.min(window.devicePixelRatio || 1, 1.5, Math.sqrt(budget / (nextWidth * nextHeight)));
    if (width === nextWidth && height === nextHeight && density === nextDensity) return;
    verifyFrame = true;
    width = nextWidth;
    height = nextHeight;
    density = nextDensity;
    renderer.setPixelRatio(density);
    renderer.setSize(width, height, false);
    systemLayer.resize(width, height, density);
  }

  function begin(emission?: Vector3) {
    hdr.begin(canvas.width, canvas.height, emission);
    renderer.setClearColor(background, 0);
    renderer.clear();
  }

  function draw(time: number) {
    frame = 0;
    try {
      renderFrame(time);
    } catch (error) {
      if (renderer.getContext().isContextLost()) return;
      failed = true;
      cancelAnimationFrame(frame);
      frame = 0;
      setFlying(false);
      events.onError(error);
    }
  }

  function renderFrame(time: number) {
    if (!destination) return;
    const enteringGalaxy = destination === 'galaxy';
    if (!enteringGalaxy && updateSystem) {
      const update = updateSystem;
      updateSystem = undefined;
      update(time);
    }
    const end = enteringGalaxy ? 0 : 1;
    if (enteringGalaxy ? !galaxy : !local || sceneSystem !== destination) return;

    // Galaxy coordinates are in light-years. The local camera stays in system units
    // so its clip planes retain enough precision for surfaces and atmospheres.
    const canFly = !motion.matches && galaxy && local && focus === sceneSystem;
    if (progress === undefined || !canFly) progress = end;
    else {
      const delta = Math.min(48, time - (previousTime ?? time - 16));
      progress = enteringGalaxy ? Math.max(end, progress - delta / 1150) : Math.min(end, progress + delta / 1150);
    }
    previousTime = progress === end ? undefined : time;
    setFlying(progress !== end);
    resize();

    const localOpacity = smoothStep(clamp((progress - .23) / .46, 0, 1));
    if (local && localOpacity > 0) {
      const { camera, hours } = local;
      const approach = smootherStep(clamp((progress - .23) / .77, 0, 1));
      const distance = 16 ** (1 - approach);
      const pose: SpaceCamera = distance === 1 || camera.projection !== 'perspective' ? camera : {
        ...camera,
        position: [
          camera.target[0] + (camera.position[0] - camera.target[0]) * distance,
          camera.target[1] + (camera.position[1] - camera.target[1]) * distance,
          camera.target[2] + (camera.position[2] - camera.target[2]) * distance,
        ],
        near: camera.near * distance,
        far: camera.far * distance,
      };
      systemLayer.draw(pose, hours, begin);
    } else begin();

    if (galaxy && localOpacity < 1) {
      const target = focus ? galaxyProjection(galaxy)(focus.position) : { x: galaxy.x, y: galaxy.y };
      const zoom = 90 ** smootherStep(clamp(progress / .69, 0, 1));
      const aim = smoothStep(clamp(progress / .55, 0, 1));
      const center = local?.camera.projection === 'perspective' ? local.camera.center : undefined;
      const x = target.x + ((center?.[0] ?? .5) * width - target.x) * aim;
      const y = target.y + ((center?.[1] ?? .5) * height - target.y) * aim;
      galaxyLayer.draw(width, height, density, {
        ...galaxy, scale: galaxy.scale * zoom,
        x: x + (galaxy.x - target.x) * zoom,
        y: y + (galaxy.y - target.y) * zoom,
      }, 1 - localOpacity, x, y, aim);
    }
    hdr.present();
    const gl = renderer.getContext();
    if (gl.isContextLost()) return;
    if (shaderFailed) throw new Error('A WebGL shader failed to compile or link');
    if (verifyFrame) {
      verifyFrame = false;
      const error = gl.getError();
      if (error !== gl.NO_ERROR) throw new Error(`WebGL frame failed (${error})`);
    }
    if (!presented) {
      presented = true;
      events.onFrame();
    }
    if (progress !== end) invalidate();
  }

  const observer = new ResizeObserver(invalidate);
  observer.observe(canvas);
  motion.addEventListener('change', invalidate, { signal });
  document.addEventListener('visibilitychange', () => {
    previousTime = undefined;
    if (document.hidden) {
      cancelAnimationFrame(frame);
      frame = 0;
    } else invalidate();
  }, { signal });
  canvas.addEventListener('webglcontextlost', event => {
    event.preventDefault();
    contextLost = true;
    cancelAnimationFrame(frame);
    frame = 0;
    progress = undefined;
    previousTime = undefined;
    setFlying(false);
  }, { signal });
  canvas.addEventListener('webglcontextrestored', () => {
    contextLost = false;
    failed = false;
    shaderFailed = false;
    presented = false;
    verifyFrame = true;
    invalidate();
  }, { signal });

  return {
    setDestination(next: SpaceDestination) {
      if (destination === next) return;
      destination = next;
      if (next && next !== 'galaxy') focus = next;
      if (!next) {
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
      local = undefined;
      systemLayer.setScene(world);
    },
    setPlanetPosition: systemLayer.setPlanetPosition,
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
      resize();
      systemLayer.prepareCamera(camera);
      local = { camera, hours };
    },
    dispose() {
      cancelAnimationFrame(frame);
      observer.disconnect();
      listeners.abort();
      systemLayer.dispose();
      galaxyLayer.dispose();
      hdr.dispose();
      renderer.dispose();
    },
  };
}

export type SpaceRenderer = ReturnType<typeof createSpaceRenderer>;
