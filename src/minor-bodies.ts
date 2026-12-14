import { seededRandom, type StarSystem } from './galaxy';
import { binaryStabilityLimits } from './binary-stability';
import { interplanetaryGaps } from './orbital-stability';
import { beltParticleLimit, radialDistribution, sampleAxis, sampleEccentricity } from './asteroid-population';
import { auInSceneUnits, orbitalPeriodHours, orbitBasis, planetPosition, solarRadiusAu, type Orbit } from './stellar-system';
import type { Vec3 } from './space-scene';

export interface MinorBody {
  id: string;
  name: string;
  code: string;
  kind: 'asteroid' | 'comet';
  type: string;
  seed: number;
  radiusKm: number;
  periodHours: number;
  orbit: Orbit;
}

function generate(system: StarSystem) {
  if (!system.star || !system.planets.length) return;
  const random = seededRandom((system.generation?.seed ?? 2711) ^ 0xabe1);
  const binary = system.binary;
  const primary = !!binary && system.planets.every(p => p.orbitCenter === 'primary');
  const mass = system.star.massSolar + (primary ? 0 : binary?.companion.massSolar ?? 0);
  const planets = system.planets.filter(p => !!p.orbitCenter === primary);
  const plane = binary?.orbit;
  const limits = binary && binaryStabilityLimits(binary.orbit, system.star.massSolar, binary.companion.massSolar);
  const bounds = {
    inner: Math.max(6 * system.star.radiusSolar * solarRadiusAu,
      limits && !primary ? 1.25 * limits.circumbinaryInnerAu : 0),
    outer: primary ? .8 * limits!.primaryOuterAu : Infinity,
  };
  const previous = Math.max(...planets.map(({ orbit }) => orbit.semiMajorAxisAu * (1 + orbit.eccentricity)));
  const gaps = interplanetaryGaps(planets, mass, bounds);
  const gap = gaps.reduce<(typeof gaps)[number] | undefined>((best, next) =>
    !best || next.outer - next.inner > best.outer - best.inner ? next : best, undefined);
  const axis = gap ? (gap.inner + gap.outer) / 2 : Math.max(bounds.inner, previous);
  const width = gap ? Math.min(.14 * axis, (gap.outer - gap.inner) * .32) : 0;
  const inclination = plane?.inclinationDegrees ?? 0;
  const node = plane?.ascendingNodeDegrees ?? 0;
  const bodies: MinorBody[] = [];
  for (let i = 0; i < 3; i++) {
    const comet = i === 2;
    const code = system.code + ['-A1', '-A2', '-C1'][i];
    const type = comet ? '혜성' : '소행성';
    const far = Math.min(previous * .94, bounds.outer);
    const near = Math.max(far * .14, bounds.inner);
    // Keep the legacy RNG stream even when an individual target is absent.
    const body: MinorBody = {
      id: ['asteroid-1', 'asteroid-2', 'comet-1'][i], kind: comet ? 'comet' : 'asteroid',
      name: system.id === 'orion' ? ['라온', '누리', '미리내'][i] : code, code, type,
      seed: Math.floor(random() * 1e8), radiusKm: Math.round(comet ? 4 + random() * 14 : 50 + random() * 170),
      periodHours: 5 + random() * 30,
      orbit: {
        semiMajorAxisAu: comet ? (near + far) / 2 : axis + (i ? .55 : -.55) * width,
        eccentricity: comet ? (far - near) / (far + near) : .22 * width / axis,
        inclinationDegrees: inclination + (comet ? 38 : i ? 3 : -3),
        ascendingNodeDegrees: node, periapsisDegrees: random() * 360,
        epochMeanAnomalyDegrees: comet ? 12 : i * 165 + random() * 60,
      },
    };
    if (comet ? far > near : width > 0) bodies.push(body);
  }
  // Orion opens with the plume clear of the belt on the sky.
  const comet = bodies.find(body => body.kind === 'comet');
  if (system.id === 'orion' && comet) Object.assign(comet.orbit, {
    ascendingNodeDegrees: 165, periapsisDegrees: 350, epochMeanAnomalyDegrees: 20,
  });
  return { bodies, mass, primary, axis, width, inclination, node };
}

const cache = new WeakMap<StarSystem, ReturnType<typeof generate>>();
export function minorSystem(system: StarSystem) {
  if (!cache.has(system)) cache.set(system, generate(system));
  return cache.get(system);
}

export function minorScene(system: StarSystem, primaryAt: (hours: number) => Vec3) {
  const model = minorSystem(system);
  if (!model) return;
  const { bodies, mass, primary, axis, width, inclination, node } = model;
  const origin: Vec3 = [0, 0, 0];
  const centerAt = primary ? primaryAt : () => origin;
  const targets = bodies.map(body => ({
    ...body,
    positionAt(hours: number): Vec3 {
      const p = planetPosition(body.orbit, hours, mass), c = centerAt(hours);
      return [c[0] + p[0], c[1] + p[1], c[2] + p[2]];
    },
    basisAt: (hours: number) => orbitBasis(body.orbit, hours, mass),
  }));
  // The density table and orbital basis are built only on entering a system.
  // Separate stream: modifying guide sampling never changes catalog targets.
  const random = seededRandom((bodies[0]?.seed ?? 0) ^ 0x54a216);
  const interval = { inner: axis - width, outer: axis + width };
  const profile = width > 0 ? radialDistribution(interval,
    system.planets.filter(p => !!p.orbitCenter === primary), mass, random) : undefined;
  const belt = profile ? Array.from({ length: beltParticleLimit }, () => {
    const semiMajorAxisAu = sampleAxis(profile, random);
    const eccentricity = sampleEccentricity(semiMajorAxisAu, interval, random);
    const orbit = {
      semiMajorAxisAu, eccentricity,
      inclinationDegrees: inclination + (random() - random()) * 5,
      ascendingNodeDegrees: node + (random() - random()) * 4,
      periapsisDegrees: random() * 360, epochMeanAnomalyDegrees: 0,
    };
    return { basis: orbitBasis(orbit, 0, mass), period: orbitalPeriodHours(orbit, mass),
      eccentricity, phase: random() * 2 * Math.PI };
  }) : [];
  return { targets, centerAt, belt, axis: axis * auInSceneUnits };
}
export type MinorScene = NonNullable<ReturnType<typeof minorScene>>;
