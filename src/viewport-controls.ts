import { createSpaceRenderer } from './space-renderer';
import type { Vec3 } from './space-scene';
import { clamp, planetAppearance, zoomBy, type Planet } from './planets';
import { createStellarLight, earthRadiusKm, starPosition, type Orbit } from './stellar-system';

const startLongitude = .43;
const startLatitude = .21;
const target: Vec3 = [0, 0, 0];
const verticalFov = 48;
const simulatedHoursPerSecond = .5;

export function mountViewport(canvas: HTMLCanvasElement, input: HTMLDivElement, onZoom: (zoom: number) => void) {
  const stage = input.parentElement!;
  const renderer = createSpaceRenderer(canvas);
  const listeners = new AbortController();
  const { signal } = listeners;
  const pointers = new Map<number, { x: number; y: number; type: string }>();
  const light = createStellarLight();
  let pinch: { distance: number; zoom: number } | undefined;
  let longitude = startLongitude;
  let latitude = startLatitude;
  let zoom = 1;
  let orbit: Orbit | undefined;
  let planetRadius = 1;
  let playing = false;
  let contextLost = false;
  let previousTime: number | undefined;
  let elapsedHours = 0;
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
    if (orbit && !contextLost && !document.hidden && !frame) frame = requestAnimationFrame(draw);
  }

  function suspend() {
    cancelAnimationFrame(frame);
    frame = 0;
    previousTime = undefined;
  }

  function draw(timestamp: number) {
    frame = 0;
    if (!orbit) return;
    if (playing && previousTime !== undefined) {
      elapsedHours += (timestamp - previousTime) * simulatedHoursPerSecond / 1000;
    }
    previousTime = playing ? timestamp : undefined;
    if (layoutDirty) {
      resize();
      layoutDirty = false;
    }
    // The tangent ray to a sphere determines its apparent radius at a fixed field of view.
    const distance = planetRadius * Math.hypot(1, focalLengthToScreenRadius / zoom);
    const horizontal = distance * Math.cos(latitude);
    light.position = starPosition(orbit, elapsedHours);
    renderer.draw({
      projection: 'perspective', verticalFov, center, target, near: .1 * planetRadius, far: 300 * planetRadius,
      // Fixed for each observation so changes in orbital distance still affect brightness.
      exposure: Math.max(1, orbit.semiMajorAxisAu ** 1.65),
      position: [-horizontal * Math.sin(longitude), -distance * Math.sin(latitude), horizontal * Math.cos(longitude)],
    }, elapsedHours, light);
    if (playing) invalidate();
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

  canvas.addEventListener('webglcontextlost', () => {
    contextLost = true;
    suspend();
  }, { signal });
  canvas.addEventListener('webglcontextrestored', () => {
    contextLost = false;
    invalidate();
  }, { signal });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) suspend();
    else invalidate();
  }, { signal });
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
      planetRadius = planet.radiusKm / earthRadiusKm;
      orbit = planet.orbit;
      renderer.setScene({
        planets: [{
          id: planet.id, appearance: planetAppearance(planet), position: target, radius: planetRadius,
          spin: { ...planet.spin, referencePlane: orbit },
        }],
        light,
      });
      reset();
    },
    setPlaying(next: boolean) {
      if (playing === next) return;
      playing = next;
      previousTime = undefined;
      invalidate();
    },
    adjustZoom(amount: number) {
      updateZoom(zoomBy(zoom, amount));
    },
    reset,
    dispose() {
      listeners.abort();
      observer.disconnect();
      suspend();
      renderer.dispose();
    },
  };
}
