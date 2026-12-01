import { galaxyRadius } from './galaxy';
import { mapMaxZoom, mapMinZoom } from './map-motion';
import { clamp } from './planets';
import type { Vec3 } from './space-scene';

const galaxyFov = 48;

export interface GalaxyControls {
  longitude: number;
  latitude: number;
  zoom: number;
  pivot: Vec3;
}

export interface GalaxyFrame {
  width: number;
  height: number;
  position: Vec3;
  forward: Vec3;
  up: Vec3;
  verticalFov: number;
  center?: readonly [number, number];
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0],
];

export function galaxyFocalLength(height: number, fov: number) {
  return height / (2 * Math.tan(fov * Math.PI / 360));
}

function orbitDistance(width: number, height: number, zoom: number) {
  const focal = galaxyFocalLength(height, galaxyFov);
  return galaxyRadius * (.32 + focal / Math.min(width * .43, height * .53)) / zoom;
}

export function createGalaxyFrame(controls: GalaxyControls, width: number, height: number): GalaxyFrame {
  const { longitude, latitude, pivot, zoom } = controls;
  const distance = orbitDistance(width, height, zoom);
  const x = Math.sin(longitude), z = Math.cos(longitude);
  const y = Math.sin(latitude), horizontal = Math.cos(latitude);
  const forward: Vec3 = [x * horizontal, -y, -z * horizontal];
  return {
    width, height, verticalFov: galaxyFov, forward,
    position: [pivot[0] - forward[0] * distance, pivot[1] - forward[1] * distance, pivot[2] - forward[2] * distance],
    up: [x * y, horizontal, -z * y],
  };
}

export function galaxyProjection(frame: GalaxyFrame) {
  const [cx, cy] = frame.center ?? [.5, .5];
  const focal = galaxyFocalLength(frame.height, frame.verticalFov);
  const right = cross(frame.forward, frame.up);
  return (position: Vec3) => {
    const relative: Vec3 = [
      position[0] - frame.position[0], position[1] - frame.position[1], position[2] - frame.position[2],
    ];
    const depth = dot(relative, frame.forward);
    if (depth <= .000002) return;
    return { x: cx * frame.width + focal * dot(relative, right) / depth, y: cy * frame.height - focal * dot(relative, frame.up) / depth, depth };
  };
}

interface Point { x: number; y: number }

export function moveGalaxyCamera(
  camera: GalaxyControls, width: number, height: number, factor: number,
  from: Point = { x: 0, y: 0 }, to = from,
) {
  const zoom = clamp(camera.zoom * factor, mapMinZoom, mapMaxZoom);
  const frame = createGalaxyFrame(camera, width, height);
  const right = cross(frame.forward, frame.up);
  const previous = orbitDistance(width, height, camera.zoom);
  const next = orbitDistance(width, height, zoom);
  const focal = galaxyFocalLength(height, frame.verticalFov);
  // Intersect the pointer rays with the plane through the orbit pivot.
  const dx = (from.x * previous - to.x * next) * width / focal;
  const dy = (to.y * next - from.y * previous) * height / focal;
  const pivot = camera.pivot;
  return {
    ...camera, zoom,
    pivot: [
      pivot[0] + right[0] * dx + frame.up[0] * dy,
      pivot[1] + right[1] * dx + frame.up[1] * dy,
      pivot[2] + right[2] * dx + frame.up[2] * dy,
    ] satisfies Vec3,
  };
}

export function galaxyScale(frame: GalaxyFrame, position: Vec3) {
  const distance = dot([
    position[0] - frame.position[0], position[1] - frame.position[1], position[2] - frame.position[2],
  ], frame.forward);
  return galaxyFocalLength(frame.height, frame.verticalFov) / Math.max(.02, distance);
}

export function fitGalaxyFrame(frame: GalaxyFrame, width: number, height: number): GalaxyFrame {
  const [x, y] = frame.center ?? [.5, .5];
  return {
    ...frame, width, height, center: [x * frame.width / width, y * frame.height / height],
    verticalFov: 2 * Math.atan(height / (2 * galaxyFocalLength(frame.height, frame.verticalFov))) * 180 / Math.PI,
  };
}
