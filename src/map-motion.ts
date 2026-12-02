import { clamp } from './planets';
import type { Vec3 } from './space-scene';

export const navigationFov = 48;
export const zoomStep = 1.2;
export const mapMinZoom = .28;
export const mapMaxZoom = 32;

export interface MapPoint {
  x: number;
  y: number;
}

export function mapPoint(element: HTMLElement, x: number, y: number): MapPoint {
  const bounds = element.getBoundingClientRect();
  return {
    x: (x - bounds.left) / Math.max(1, bounds.width) - .5,
    y: (y - bounds.top) / Math.max(1, bounds.height) - .5,
  };
}

export function mapPinch(element: HTMLElement, touches: Iterable<MapPoint>) {
  const [first, second] = touches;
  return {
    midpoint: mapPoint(element, (first.x + second.x) / 2, (first.y + second.y) / 2),
    distance: Math.max(1, Math.hypot(first.x - second.x, first.y - second.y)),
  };
}

export function shiftMapPivot(
  pivot: Vec3, forward: Vec3, up: Vec3, previousDistance: number, nextDistance: number,
  width: number, height: number, focalLength: number, from: MapPoint = { x: 0, y: 0 }, to = from,
): Vec3 {
  // Keep the point on the plane through the pivot at the same pointer or pinch position.
  const right: Vec3 = [
    forward[1] * up[2] - forward[2] * up[1],
    forward[2] * up[0] - forward[0] * up[2],
    forward[0] * up[1] - forward[1] * up[0],
  ];
  const dx = (from.x * previousDistance - to.x * nextDistance) * width / focalLength;
  const dy = (to.y * nextDistance - from.y * previousDistance) * height / focalLength;
  return [
    pivot[0] + right[0] * dx + up[0] * dy,
    pivot[1] + right[1] * dx + up[1] * dy,
    pivot[2] + right[2] * dx + up[2] * dy,
  ];
}

export function mapWheelFactor(event: WheelEvent, height: number, delta = event.deltaY) {
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? height : 1;
  return Math.exp(clamp(-delta * unit * .0018, -1.4, 1.4));
}

export function arrowPan(key: string, step = .09): MapPoint | undefined {
  switch (key) {
    case 'ArrowLeft': return { x: step, y: 0 };
    case 'ArrowRight': return { x: -step, y: 0 };
    case 'ArrowUp': return { x: 0, y: step };
    case 'ArrowDown': return { x: 0, y: -step };
  }
}
