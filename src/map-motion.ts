import { clamp } from './planets';

export const mapMinZoom = .28;
export const mapMaxZoom = 32;
export const initialMapFraming = { panX: 0, panY: 0, zoom: 1 };

interface MapFraming {
  panX: number;
  panY: number;
  zoom: number;
}

interface MapPoint {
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

export function transformMap<T extends MapFraming>(
  camera: T, factor: number, from: MapPoint = { x: 0, y: 0 }, to = from,
): T {
  const zoom = clamp(camera.zoom * factor, mapMinZoom, mapMaxZoom);
  const ratio = zoom / camera.zoom;
  return {
    ...camera, zoom,
    panX: to.x + (camera.panX - from.x) * ratio,
    panY: to.y + (camera.panY - from.y) * ratio,
  };
}

export function mapWheelFactor(event: WheelEvent, height: number) {
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? height : 1;
  return Math.exp(clamp(-event.deltaY * unit * .0018, -1.4, 1.4));
}

export function arrowPan(key: string, step = .09): MapPoint | undefined {
  switch (key) {
    case 'ArrowLeft': return { x: step, y: 0 };
    case 'ArrowRight': return { x: -step, y: 0 };
    case 'ArrowUp': return { x: 0, y: step };
    case 'ArrowDown': return { x: 0, y: -step };
  }
}
