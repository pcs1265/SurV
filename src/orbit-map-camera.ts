import type { StarSystem } from './galaxy';
import { mapMaxZoom, mapMinZoom, shiftMapPivot, type MapPoint } from './map-motion';
import { clamp } from './planets';
import type { Vec3 } from './space-scene';
import { auInSceneUnits } from './stellar-system';

const approachRadius = 12;

interface OrbitMapProjection {
  overviewDistance: number;
  width: number;
  height: number;
  focalLength: number;
}

export function initialOrbitMapView(system: StarSystem, pivot: Vec3) {
  return { longitude: Math.atan2(-system.position[0], system.position[2]), latitude: .18, roll: 0, zoom: 1, pivot };
}

export function orbitSystemRadius(system: StarSystem) {
  return Math.max(...system.planets.map(({ orbit }) => orbit.semiMajorAxisAu * (1 + orbit.eccentricity))) * auInSceneUnits;
}

export function orbitMapDistance(radius: number, stageWidth: number, stageHeight: number, focalLength: number) {
  const mapRadius = Math.min(stageWidth * .82, stageHeight * .78) / 2;
  return radius * Math.max(2.2, focalLength / mapRadius);
}

export function orbitMapDirection(longitude: number, latitude: number): { forward: Vec3; up: Vec3 } {
  const x = Math.sin(longitude), z = Math.cos(longitude);
  const y = Math.sin(latitude), horizontal = Math.cos(latitude);
  return { forward: [x * horizontal, -y, -z * horizontal], up: [x * y, horizontal, -z * y] };
}

export function moveOrbitMapCamera(
  camera: ReturnType<typeof initialOrbitMapView>, projection: OrbitMapProjection,
  factor: number, from?: MapPoint, to?: MapPoint, maxZoom = Math.max(mapMaxZoom, camera.zoom),
) {
  const { overviewDistance, width, height, focalLength } = projection;
  const zoom = clamp(camera.zoom * factor, Math.min(mapMinZoom, maxZoom), maxZoom);
  const { forward, up } = orbitMapDirection(camera.longitude, camera.latitude);
  const previous = overviewDistance / camera.zoom;
  const next = overviewDistance / zoom;
  const pivot = shiftMapPivot(camera.pivot, forward, up, previous, next, width, height, focalLength, from, to);
  return { ...camera, zoom, pivot };
}

export function approachOrbitMapBody(
  camera: ReturnType<typeof initialOrbitMapView>, projection: OrbitMapProjection,
  body: { position: Vec3; radius: number }, factor: number, from: MapPoint, to: MapPoint,
) {
  const { forward } = orbitMapDirection(camera.longitude, camera.latitude);
  const { overviewDistance } = projection;
  const { pivot } = camera;
  const offset = (body.position[0] - pivot[0]) * forward[0]
    + (body.position[1] - pivot[1]) * forward[1] + (body.position[2] - pivot[2]) * forward[2];
  const depth = overviewDistance / camera.zoom + offset;
  const closest = body.radius * approachRadius;
  if (depth <= closest) return { camera, ready: true };

  // Move the orbit pivot onto the planet's depth plane without changing the current viewpoint.
  const rebased = {
    ...camera, zoom: overviewDistance / depth,
    pivot: [pivot[0] + forward[0] * offset, pivot[1] + forward[1] * offset, pivot[2] + forward[2] * offset] as Vec3,
  };
  const maxZoom = overviewDistance / closest;
  const next = moveOrbitMapCamera(rebased, projection, factor, from, to, maxZoom);
  return { camera: next, ready: next.zoom === maxZoom };
}
