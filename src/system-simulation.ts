import { satellites, moonBasis } from './satellites';
import type { StarSystem } from './galaxy';
import type { Planet } from './planets';
import type { Vec3 } from './space-scene';
import { luminosityOf, orbitalState, orbitPath, orbitBasis } from './stellar-system';

interface BodyState {
  // Distances are in Earth radii and velocities are in Earth radii per hour.
  position: Vec3;
  velocity: Vec3;
}

const origin: Vec3 = [0, 0, 0];
const stationary: BodyState = { position: origin, velocity: origin };
const scale = ([x, y, z]: Vec3, factor: number): Vec3 => [x * factor, y * factor, z * factor];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];

export function planetHostMass(system: StarSystem, planet: Planet) {
  const primary = system.blackHole ?? system.star;
  return primary.massSolar + (planet.orbitCenter === 'primary' ? 0 : system.binary?.companion.massSolar ?? 0);
}

const companions = new WeakMap<StarSystem, WeakMap<Planet, ReturnType<typeof satellites>>>();

export function companionsOf(system: StarSystem, planet: Planet) {
  let cache = companions.get(system);
  if (!cache) {
    cache = new WeakMap();
    companions.set(system, cache);
  }
  let value = cache.get(planet);
  if (!value) {
    const luminosity = planet.orbitCenter === 'primary' && system.star ? luminosityOf(system.star) : system.luminosity;
    value = satellites(planet, planetHostMass(system, planet), luminosity);
    cache.set(planet, value);
  }
  return value;
}

export function createSystemSimulation(system: StarSystem, includeMoons = true) {
  const primary = system.blackHole ?? system.star;
  const binary = system.binary;
  const companionMass = binary?.companion.massSolar ?? 0;
  const totalMass = primary.massSolar + companionMass;
  const stellarOrbits = new Map<string, number>();
  if (binary) {
    stellarOrbits.set(primary.id, -companionMass / totalMass);
    stellarOrbits.set(binary.companion.id, primary.massSolar / totalMass);
  }

  let cachedHours = NaN;
  let states: ReadonlyMap<string, BodyState>;
  function stateAt(hours: number) {
    if (cachedHours === hours) return states;
    const frame = new Map<string, BodyState>([[primary.id, stationary]]);
    if (binary) {
      const relative = orbitalState(binary.orbit, hours, totalMass);
      for (const [id, fraction] of stellarOrbits) {
        frame.set(id, { position: scale(relative.position, fraction), velocity: scale(relative.velocity, fraction) });
      }
    }
    const primaryState = frame.get(primary.id)!;
    for (const planet of system.planets) {
      const relative = orbitalState(planet.orbit, hours, planetHostMass(system, planet));
      frame.set(planet.id, planet.orbitCenter === 'primary' ? {
        position: add(primaryState.position, relative.position),
        velocity: add(primaryState.velocity, relative.velocity),
      } : relative);
    }
    if (includeMoons) for (const planet of system.planets) {
      const parent = frame.get(planet.id)!;
      for (const moon of companionsOf(system, planet).moons) {
        const [offset, tangent] = moonBasis(moon, hours);
        frame.set(moon.id, {
          position: add(parent.position, offset),
          velocity: add(parent.velocity, scale(tangent, 2 * Math.PI / moon.periodHours)),
        });
      }
    }
    cachedHours = hours;
    states = frame;
    return states;
  }

  return {
    stateAt,
    planetOrbitBasis: (planet: Planet, hours: number) => orbitBasis(planet.orbit, hours, planetHostMass(system, planet)),
    stellarOrbitBasis(id: string, hours: number): readonly [Vec3, Vec3] {
      const fraction = stellarOrbits.get(id);
      if (!binary || fraction === undefined) return [origin, origin];
      const [c, s] = orbitBasis(binary.orbit, hours, totalMass);
      return [scale(c, fraction), scale(s, fraction)];
    },
    planetOrbit: (planet: Planet, hours: number) => orbitPath(planet.orbit, hours, planetHostMass(system, planet)),
    stellarOrbit(id: string, hours: number) {
      const fraction = stellarOrbits.get(id);
      return binary && fraction !== undefined
        ? orbitPath(binary.orbit, hours, totalMass).map(point => scale(point, fraction)) : [];
    },
  };
}
