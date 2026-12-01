import type { StarSystem } from './galaxy';
import { initialMapFraming } from './map-motion';
import type { Vec3 } from './space-scene';
import { auInSceneUnits } from './stellar-system';

export const observationFov = 48;

export function initialOrbitMapView(system: StarSystem) {
  return { longitude: Math.atan2(-system.position[0], system.position[2]), latitude: .18, roll: 0, ...initialMapFraming };
}

export function orbitSystemRadius(system: StarSystem) {
  return Math.max(...system.planets.map(({ orbit }) => orbit.semiMajorAxisAu * (1 + orbit.eccentricity))) * auInSceneUnits;
}

export function orbitMapDistance(radius: number, stageWidth: number, stageHeight: number, focalLength: number) {
  const mapRadius = Math.min(stageWidth * .82, stageHeight * .78) / 2;
  return radius * Math.max(2.2, focalLength / mapRadius);
}

export function orbitMapDirection(longitude: number, latitude: number): { radial: Vec3; up: Vec3 } {
  const x = Math.sin(longitude), z = Math.cos(longitude);
  const y = Math.sin(latitude), horizontal = Math.cos(latitude);
  return { radial: [-x * horizontal, y, z * horizontal], up: [x * y, horizontal, -z * y] };
}
