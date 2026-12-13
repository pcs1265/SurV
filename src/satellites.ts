import type { Planet } from './planets';
import type { Vec3, PlanetAppearance } from './space-scene';
import { radiansPerDegree } from './celestial-rotation';
import { earthGravityParameter, earthRadiusKm, auInSceneUnits } from './stellar-system';

export interface Moon {
  id: string;
  name: string;
  code: string;
  type: string;
  parent: Planet;
  radiusKm: number;
  distanceKm: number;
  periodHours: number;
  phase: number;
  appearance: PlanetAppearance;
}

export const moonSurfaces: PlanetAppearance[] = [
  { terrain: 'rock', seed: 413 }, { terrain: 'ice', seed: 517 }, { terrain: 'rock', seed: 628 },
];

// Rotate from the local equator through the axial tilt and then the orbital plane.
function orient([x, y, z]: Vec3, tilt: number, azimuth: number): Vec3 {
  const a = tilt * radiansPerDegree, b = azimuth * radiansPerDegree;
  const depth = y * Math.sin(a) + z * Math.cos(a);
  return [x * Math.cos(b) + depth * Math.sin(b), y * Math.cos(a) - z * Math.sin(a),
    depth * Math.cos(b) - x * Math.sin(b)];
}

export function moonBasis(moon: Moon, hours: number): readonly [Vec3, Vec3] {
  const { spin, orbit } = moon.parent;
  const angle = moon.phase + 2 * Math.PI * (hours % moon.periodHours) / moon.periodHours;
  const radius = moon.distanceKm / earthRadiusKm;
  const x = radius * Math.cos(angle), z = -radius * Math.sin(angle);
  const world = (v: Vec3) => orient(orient(v, spin.tiltDegrees, spin.azimuthDegrees),
    orbit.inclinationDegrees, orbit.ascendingNodeDegrees);
  return [world([x, 0, z]), world([z, 0, -x])];
}

export function satellites(parent: Planet, hostMassSolar: number) {
  const { orbit, massEarth, radiusKm, appearance } = parent;
  const seed = Math.abs(appearance.seed);
  const giant = appearance.terrain === 'gas';
  const hillKm = orbit.semiMajorAxisAu * auInSceneUnits * earthRadiusKm * (1 - orbit.eccentricity)
    * Math.cbrt(massEarth / (3 * hostMassSolar * 332946));
  const limit = hillKm * .35 / radiusKm;
  const ring = limit > 2.4 && (giant || parent.id === 'eira')
    ? { seed, inner: 1.28, outer: giant ? 2.34 : 1.86, opticalDepth: giant ? 1.1 : .43,
      // Full vertical extent in planet radii, including the diffuse dust layer.
      thickness: (giant ? 12 : 2) / radiusKm } : undefined;
  const count = giant ? 3 : parent.id === 'selene' || parent.id === 'eira' || seed % 3 === 0 ? 1 : 0;
  const moons: Moon[] = [];
  for (let i = 0; i < count; i++) {
    const distanceKm = radiusKm * (giant ? 3.6 : 4.8) * 1.83 ** i;
    if (distanceKm > limit * radiusKm) break;
    const code = parent.code + '-' + String.fromCharCode(97 + i);
    moons.push({
      id: parent.id + '-moon-' + (i + 1), name: parent.name + ' ' + ['I', 'II', 'III'][i],
      code, parent, type: '자연 위성', distanceKm,
      radiusKm: Math.max(1, Math.round(radiusKm * (giant ? [.046, .061, .038][i] : .19))),
      periodHours: 2 * Math.PI * Math.sqrt(distanceKm ** 3 / (earthGravityParameter * massEarth)) / 3600,
      phase: (seed * 1.37 + i * 2.4) % (2 * Math.PI),
      appearance: moonSurfaces[(seed + i) % moonSurfaces.length],
    });
  }
  return { moons, ring };
}
