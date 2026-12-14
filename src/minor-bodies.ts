import { seededRandom, type StarSystem } from './galaxy';
import { binaryStabilityLimits } from './binary-stability';
import { interplanetaryGaps } from './orbital-stability';
import { allocateBeltParticles, radialDistribution, sampleAxis, sampleEccentricity, type BeltParticle } from './asteroid-population';
import { auInSceneUnits, orbitalPeriodHours, orbitBasis, planetPosition, solarRadiusAu, type Orbit } from './stellar-system';
import type { Vec3 } from './space-scene';

export type MinorHost = 'primary' | 'barycenter';

export interface MinorBody {
  host: MinorHost;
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

export interface AsteroidBelt {
  id: string;
  host: MinorHost;
  axis: number;
  width: number;
}
interface HostModel {
  id: MinorHost;
  mass: number;
  inclination: number;
  node: number;
  inner: number;
  outer: number;
  planetExtent: number;
  belts: AsteroidBelt[];
}
function generate(system: StarSystem) {
  if (!system.star || !system.planets.length) return;
  const star = system.star;
  const seed = (system.generation?.seed ?? 2711) ^ 0xabe1;
  const random = seededRandom(seed);
  const binary = system.binary;
  const limits = binary && binaryStabilityLimits(binary.orbit, star.massSolar, binary.companion.massSolar);
  const legacyHost: MinorHost = binary && system.planets.every(p => p.orbitCenter === 'primary')
    ? 'primary' : 'barycenter';
  const hosts: HostModel[] = [];
  for (const id of ['barycenter', 'primary'] as const) {
    if (id === 'primary' && !binary) continue;
    const planets = system.planets.filter(p => (p.orbitCenter === 'primary') === (id === 'primary'));
    if (!planets.length) continue;
    const mass = star.massSolar + (id === 'barycenter' ? binary?.companion.massSolar ?? 0 : 0);
    const inner = Math.max(6 * star.radiusSolar * solarRadiusAu,
      id === 'barycenter' && limits ? 1.25 * limits.circumbinaryInnerAu : 0);
    const outer = id === 'primary' ? .8 * limits!.primaryOuterAu : Infinity;
    const belts = interplanetaryGaps(planets, mass, { inner, outer }).map((gap, index) => {
      const axis = (gap.inner + gap.outer) / 2;
      return { id: id + '-' + (index + 1), host: id, axis,
        width: Math.min(.14 * axis, (gap.outer - gap.inner) * .32) };
    });
    hosts.push({ id, mass, inner, outer, belts,
      planetExtent: Math.max(...planets.map(({ orbit }) => orbit.semiMajorAxisAu * (1 + orbit.eccentricity))),
      inclination: binary?.orbit.inclinationDegrees ?? 0,
      node: binary?.orbit.ascendingNodeDegrees ?? 0 });
  }
  const belts = hosts.flatMap(host => host.belts);
  // Keep existing target IDs, seeds and the legacy host when it still has a
  // candidate. Other belts remain lightweight map populations, not new meshes.
  const ranked = [...belts].sort((a,b) =>
    Number(b.host === legacyHost) - Number(a.host === legacyHost) || b.width - a.width);
  const main = ranked[0];
  const cometHost = hosts.find(host => host.id === legacyHost) ?? hosts[0];
  const bodies: MinorBody[] = [];
  for (let i = 0; i < 3; i++) {
    const comet = i === 2;
    const belt = i === 1 ? ranked.find(b => b.host !== main?.host) ?? main : main;
    const host = comet ? cometHost : hosts.find(h => h.id === belt?.host) ?? cometHost;
    if (!host) continue;
    const far = Math.min(host.planetExtent * .94, host.outer);
    const near = Math.max(far * .14, host.inner);
    const axis = belt?.axis ?? Math.max(host.inner, host.planetExtent);
    const width = belt?.width ?? 0;
    const code = system.code + ['-A1', '-A2', '-C1'][i];
    const body: MinorBody = {
      host: host.id,
      id: ['asteroid-1', 'asteroid-2', 'comet-1'][i], kind: comet ? 'comet' : 'asteroid',
      name: system.id === 'orion' ? ['라온', '누리', '미리내'][i] : code, code,
      type: comet ? '혜성' : '소행성',
      seed: Math.floor(random() * 1e8), radiusKm: Math.round(comet ? 4 + random() * 14 : 50 + random() * 170),
      periodHours: 5 + random() * 30,
      orbit: {
        semiMajorAxisAu: comet ? (near + far) / 2 : axis + (i ? .55 : -.55) * width,
        eccentricity: comet ? (far - near) / (far + near) : .22 * width / axis,
        inclinationDegrees: host.inclination + (comet ? 38 : i ? 3 : -3),
        ascendingNodeDegrees: host.node, periapsisDegrees: random() * 360,
        epochMeanAnomalyDegrees: comet ? 12 : i * 165 + random() * 60,
      },
    };
    if (comet ? far > near : !!belt) bodies.push(body);
  }
  const comet = bodies.find(body => body.kind === 'comet');
  if (system.id === 'orion' && comet) Object.assign(comet.orbit, {
    ascendingNodeDegrees: 165, periapsisDegrees: 350, epochMeanAnomalyDegrees: 20,
  });
  return { bodies, hosts, belts, seed };
}

const cache = new WeakMap<StarSystem, ReturnType<typeof generate>>();
export function minorSystem(system: StarSystem) {
  if (!cache.has(system)) cache.set(system, generate(system));
  return cache.get(system);
}

export function minorScene(system: StarSystem, primaryAt: (hours: number) => Vec3) {
  const model = minorSystem(system);
  if (!model) return;
  const origin: Vec3 = [0, 0, 0];
  const centerFor = (host: MinorHost) => host === 'primary' ? primaryAt : () => origin;
  const targets = model.bodies.map(body => {
    const mass = model.hosts.find(host => host.id === body.host)!.mass;
    const centerAt = centerFor(body.host);
    return {
      ...body, centerAt,
      positionAt(hours: number): Vec3 {
        const p = planetPosition(body.orbit, hours, mass), c = centerAt(hours);
        return [c[0] + p[0], c[1] + p[1], c[2] + p[2]];
      },
      basisAt: (hours: number) => orbitBasis(body.orbit, hours, mass),
    };
  });
  // A single system-wide point budget, apportioned by a bounded radial span
  // proxy rather than claiming to know the physical number of asteroids.
  const counts = allocateBeltParticles(model.belts.map(belt => belt.width / belt.axis));
  const comet = targets.find(body => body.kind === 'comet');
  const groups = model.hosts.map(host => {
    const belt: BeltParticle[] = [];
    const planets = system.planets.filter(p => (p.orbitCenter === 'primary') === (host.id === 'primary'));
    for (const annulus of host.belts) {
      const index = model.belts.indexOf(annulus);
      const random = seededRandom(model.seed ^ 0x54a216 ^ Math.imul(index + 1, 0x9e3779b9));
      const interval = { inner: annulus.axis - annulus.width, outer: annulus.axis + annulus.width };
      const profile = radialDistribution(interval, planets, host.mass, random);
      for (let i = 0; i < counts[index]; i++) {
        const semiMajorAxisAu = sampleAxis(profile, random);
        const eccentricity = sampleEccentricity(semiMajorAxisAu, interval, random);
        const orbit = {
          semiMajorAxisAu, eccentricity,
          inclinationDegrees: host.inclination + (random() - random()) * 5,
          ascendingNodeDegrees: host.node + (random() - random()) * 4,
          periapsisDegrees: random() * 360, epochMeanAnomalyDegrees: 0,
        };
        belt.push({ basis: orbitBasis(orbit, 0, host.mass), period: orbitalPeriodHours(orbit, host.mass),
          eccentricity, phase: random() * 2 * Math.PI });
      }
    }
    const localComet = comet?.host === host.id ? comet : undefined;
    const largest = host.belts.reduce<AsteroidBelt | undefined>((a,b) => !a || b.width > a.width ? b : a, undefined);
    return { host: host.id, belt, centerAt: centerFor(host.id), comet: localComet,
      tailAxis: (largest?.axis ?? localComet?.orbit.semiMajorAxisAu ?? 0) * auInSceneUnits };
  }).filter(group => group.belt.length || group.comet);
  return { targets, groups };
}
export type MinorScene = NonNullable<ReturnType<typeof minorScene>>;
