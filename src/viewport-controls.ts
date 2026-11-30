import { createPlanetRenderer } from './planet-renderer';
import { clamp, zoomBy, type Planet } from './planets';

const startLongitude = .43;
const startLatitude = .21;

export function mountViewport(canvas: HTMLCanvasElement, onZoom: (zoom: number) => void) {
  const stage = canvas.parentElement!;
  const renderer = createPlanetRenderer(canvas);
  const listeners = new AbortController();
  const { signal } = listeners;
  const pointers = new Map<number, { x: number; y: number; type: string }>();
  let pinch: { distance: number; zoom: number } | undefined;
  let longitude = startLongitude;
  let latitude = startLatitude;
  let zoom = 1;
  let autoSpin = false;
  let paused = false;
  let ready = false;
  let frame = 0;
  let lastRender: number | undefined;

  function invalidate() {
    if (ready && !frame) frame = requestAnimationFrame(draw);
  }

  function draw(time: number) {
    frame = 0;
    const spinning = autoSpin && !paused && !pointers.size;
    if (spinning && lastRender !== undefined) {
      longitude = (longitude + Math.min(time - lastRender, 100) * .00016) % (2 * Math.PI);
    }
    lastRender = time;
    renderer.draw(longitude, latitude, zoom);
    if (spinning) invalidate();
  }

  function updateZoom(next: number) {
    if (zoom === next) return;
    zoom = next;
    onZoom(zoom);
    invalidate();
  }

  function reset() {
    longitude = startLongitude;
    latitude = startLatitude;
    lastRender = undefined;
    updateZoom(1);
    invalidate();
  }

  function pinchDistance() {
    const [first, second] = pointers.values();
    return Math.max(1, Math.hypot(first.x - second.x, first.y - second.y));
  }

  canvas.addEventListener('wheel', event => {
    if (event.ctrlKey || !event.deltaY) return;
    const next = zoomBy(zoom, event.deltaY > 0 ? -.05 : .05);
    if (next === zoom) return;
    event.preventDefault();
    updateZoom(next);
  }, { passive: false, signal });

  canvas.addEventListener('pointerdown', event => {
    if (pointers.size >= 2 || event.button !== 0) return;
    const existing = pointers.values().next().value;
    if (existing && (event.pointerType !== 'touch' || existing.type !== 'touch')) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY, type: event.pointerType });
    canvas.setPointerCapture(event.pointerId);
    if (pointers.size === 2) pinch = { distance: pinchDistance(), zoom };
    canvas.classList.add('dragging');
  }, { signal });

  canvas.addEventListener('pointermove', event => {
    const point = pointers.get(event.pointerId);
    if (!point) return;
    const dx = event.clientX - point.x;
    const dy = event.clientY - point.y;
    point.x = event.clientX;
    point.y = event.clientY;
    if (pinch) {
      updateZoom(zoomBy(0, pinch.zoom * pinchDistance() / pinch.distance));
      return;
    }
    const sensitivity = 3 / Math.max(1, Math.min(canvas.clientWidth, canvas.clientHeight));
    longitude -= dx * sensitivity;
    latitude = clamp(latitude - dy * sensitivity, -1.45, 1.45);
    invalidate();
  }, { signal });

  function releasePointer(event: PointerEvent) {
    if (!pointers.delete(event.pointerId)) return;
    pinch = undefined;
    if (pointers.size) return;
    lastRender = undefined;
    canvas.classList.remove('dragging');
    invalidate();
  }

  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
    canvas.addEventListener(event, releasePointer, { signal });
  }

  canvas.addEventListener('keydown', event => {
    switch (event.key) {
      case 'ArrowLeft': longitude -= .16; break;
      case 'ArrowRight': longitude += .16; break;
      case 'ArrowUp': latitude = clamp(latitude - .16, -1.45, 1.45); break;
      case 'ArrowDown': latitude = clamp(latitude + .16, -1.45, 1.45); break;
      default: return;
    }
    event.preventDefault();
    invalidate();
  }, { signal });

  canvas.addEventListener('webglcontextrestored', invalidate, { signal });
  const observer = new ResizeObserver(() => {
    const width = Math.max(1, stage.clientWidth);
    const height = Math.max(1, stage.clientHeight);
    renderer.resize(width, height);
    const orbit = Math.min(width * .83, height * .86);
    stage.style.setProperty('--orbit-size', `${orbit}px`);
    invalidate();
  });
  observer.observe(stage);

  return {
    setPlanet(planet: Planet) {
      renderer.setPlanet(planet);
      ready = true;
      reset();
    },
    setMotion(spin: boolean, modalOpen: boolean) {
      autoSpin = spin;
      paused = modalOpen;
      lastRender = undefined;
      invalidate();
    },
    adjustZoom(amount: number) {
      updateZoom(zoomBy(zoom, amount));
    },
    reset,
    dispose() {
      listeners.abort();
      observer.disconnect();
      cancelAnimationFrame(frame);
      renderer.dispose();
    },
  };
}
