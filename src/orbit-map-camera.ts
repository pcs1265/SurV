import type { StarSystem } from './galaxy';
import { mapMaxZoom, mapMinZoom, shiftMapPivot, type MapPoint } from './map-motion';
import { clamp } from './planets';
import type { Vec3 } from './space-scene';
import { auInSceneUnits } from './stellar-system';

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
  let primaryApoapsis = 0;
  let companionApoapsis = 0;
  if (system.binary) {
    const { companion, orbit } = system.binary;
    const separation = orbit.semiMajorAxisAu * (1 + orbit.eccentricity);
    primaryApoapsis = separation * companion.massSolar / (system.star.massSolar + companion.massSolar);
    companionApoapsis = separation - primaryApoapsis;
  }
  const planetExtents = system.planets.map(({ orbit, orbitCenter }) =>
    orbit.semiMajorAxisAu * (1 + orbit.eccentricity) + (orbitCenter === 'primary' ? primaryApoapsis : 0));
  return Math.max(primaryApoapsis, companionApoapsis, ...planetExtents) * auInSceneUnits;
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
  factor: number, from?: MapPoint, to?: MapPoint,
) {
  const { overviewDistance, width, height, focalLength } = projection;
  const zoom = clamp(camera.zoom * factor, mapMinZoom, mapMaxZoom);
  const { forward, up } = orbitMapDirection(camera.longitude, camera.latitude);
  const previous = overviewDistance / camera.zoom;
  const next = overviewDistance / zoom;
  const pivot = shiftMapPivot(camera.pivot, forward, up, previous, next, width, height, focalLength, from, to);
  return { ...camera, zoom, pivot };
}
