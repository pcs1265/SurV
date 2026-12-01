import { createSpaceRenderer } from './space-renderer';
import type { SceneLight, Vec3 } from './space-scene';
import { clamp, zoomBy, type Planet } from './planets';

const startLongitude = .43;
const startLatitude = .21;
const target: Vec3 = [0, 0, 0];
const planetRadius = 1;
const verticalFov = 48;
const star: SceneLight = {
  position: [-68, 48, Math.sqrt(10_000 - 68 ** 2 - 48 ** 2)],
  radius: .8,
  color: [1, 1, 1],
  irradiance: 10_000,
};

export function mountViewport(canvas: HTMLCanvasElement, input: HTMLDivElement, onZoom: (zoom: number) => void) {
  const stage = input.parentElement!;
  const renderer = createSpaceRenderer(canvas);
  const listeners = new AbortController();
  const { signal } = listeners;
  const pointers = new Map<number, { x: number; y: number; type: string }>();
  let pinch: { distance: number; zoom: number } | undefined;
  let longitude = startLongitude;
  let latitude = startLatitude;
  let zoom = 1;
  let ready = false;
  let frame = 0;
  let layoutDirty = true;
  let center: readonly [number, number] = [.5, .5];
  let focalLengthToScreenRadius = 1;

  function resize() {
    const viewport = canvas.getBoundingClientRect();
    const anchor = stage.getBoundingClientRect();
    const width = Math.max(1, viewport.width);
    const height = Math.max(1, viewport.height);
    renderer.resize(width, height);
    const screenRadius = Math.max(1, Math.min(anchor.width * .76, anchor.height * .79) / 2);
    const focalLength = height / (2 * Math.tan(verticalFov * Math.PI / 360));
    focalLengthToScreenRadius = focalLength / screenRadius;
    const x = anchor.left + anchor.width / 2 - viewport.left;
    const y = anchor.top + anchor.height / 2 - viewport.top;
    center = [x / width, y / height];
  }

  function invalidate() {
    if (ready && !frame) frame = requestAnimationFrame(draw);
  }

  function draw() {
    frame = 0;
    if (layoutDirty) {
      resize();
      layoutDirty = false;
    }
    // The tangent ray to a sphere determines its apparent radius at a fixed field of view.
    const distance = planetRadius * Math.hypot(1, focalLengthToScreenRadius / zoom);
    const horizontal = distance * Math.cos(latitude);
    renderer.draw({
      projection: 'perspective', verticalFov, center, target, near: .1, far: 300,
      position: [-horizontal * Math.sin(longitude), -distance * Math.sin(latitude), horizontal * Math.cos(longitude)],
    });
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
    updateZoom(1);
    invalidate();
  }

  function pinchDistance() {
    const [first, second] = pointers.values();
    return Math.max(1, Math.hypot(first.x - second.x, first.y - second.y));
  }

  input.addEventListener('wheel', event => {
    if (event.ctrlKey || !event.deltaY) return;
    const next = zoomBy(zoom, event.deltaY > 0 ? -.05 : .05);
    if (next === zoom) return;
    event.preventDefault();
    updateZoom(next);
  }, { passive: false, signal });

  input.addEventListener('pointerdown', event => {
    if (pointers.size >= 2 || event.button !== 0) return;
    const existing = pointers.values().next().value;
    if (existing && (event.pointerType !== 'touch' || existing.type !== 'touch')) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY, type: event.pointerType });
    input.setPointerCapture(event.pointerId);
    if (pointers.size === 2) pinch = { distance: pinchDistance(), zoom };
    input.classList.add('dragging');
  }, { signal });

  input.addEventListener('pointermove', event => {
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
    const sensitivity = 3 / Math.max(1, Math.min(input.clientWidth, input.clientHeight));
    longitude += dx * sensitivity;
    latitude = clamp(latitude - dy * sensitivity, -1.45, 1.45);
    invalidate();
  }, { signal });

  function releasePointer(event: PointerEvent) {
    if (!pointers.delete(event.pointerId)) return;
    pinch = undefined;
    if (pointers.size) return;
    input.classList.remove('dragging');
  }

  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
    input.addEventListener(event, releasePointer, { signal });
  }

  input.addEventListener('keydown', event => {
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
  function updateLayout() {
    layoutDirty = true;
    invalidate();
  }
  const observer = new ResizeObserver(updateLayout);
  observer.observe(canvas);
  observer.observe(stage);
  window.addEventListener('resize', updateLayout, { passive: true, signal });
  window.addEventListener('scroll', updateLayout, { passive: true, signal });

  return {
    setPlanet(planet: Planet) {
      renderer.setScene({ planets: [{ id: planet.id, appearance: planet.appearance, position: target, radius: planetRadius }], light: star });
      ready = true;
      reset();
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
