import { evolvedSpin } from './planet-dynamics';
import { planets, type Planet } from './planets';
import { samplePlanetBulk, derivePlanetEnvironment } from './planet-formation';
import { createSystemSimulation } from './system-simulation';
import { stellarWind, addWind, maximumWind } from './space-weather';
import { auInSceneUnits, luminosityOf, solarRadiusAu, star, type Orbit, type Star } from './stellar-system';
import type { Vec3 } from './space-scene';
import { blackHole, type BlackHole } from './black-hole';
import { binaryStabilityLimits } from './binary-stability';
import { armPosition } from './galaxy-arms';

export type StarSystem = {
  id: string;
  name: string;
  code: string;
  position: Vec3;
  luminosity: number;
  architecture: string;
  planets: readonly Planet[];
  generation?: { version: number; seed: number };
} & ({ star: Star; binary?: { companion: Star; orbit: Orbit }; blackHole?: never }
  | { blackHole: BlackHole; star?: never; binary?: never });

// Coordinates are in light-years and are separate from each system's AU-scale scene.
export const galaxyRadius = 48000;

export function seededRandom(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ state >>> 15, state | 1);
    mixed ^= mixed + Math.imul(mixed ^ mixed >>> 7, mixed | 61);
    return ((mixed ^ mixed >>> 14) >>> 0) / 4294967296;
  };
}

const names = [
  '아르카', '리라', '키그누스', '페가수스', '아퀼라', '델피누스', '안드로메다', '카시오페아',
  '아우리가', '피닉스', '벨라', '카라이나', '코르부스', '드라코', '페르세우스', '세페우스',
];

const starClasses = [
  { type: 'M형 주계열성', mass: .42, radius: .44, temperature: 3550, binaryChance: .23 },
  { type: 'K형 주계열성', mass: .78, radius: .78, temperature: 4850, binaryChance: .30 },
  { type: 'G형 주계열성', mass: 1.0, radius: 1.0, temperature: 5720, binaryChance: .33 },
  { type: 'F형 주계열성', mass: 1.28, radius: 1.34, temperature: 6520, binaryChance: .38 },
];

const companionSequence = [
  { ...starClasses[0], mass: .10, radius: .13, temperature: 2900 },
  ...starClasses,
  { ...starClasses[3], mass: 1.4, radius: 1.47, temperature: 6800 },
];

function round(value: number, digits = 2) {
  return Number(value.toFixed(digits));
}

const architectures = [
  { name: '밀집형 행성계', innerOrbit: [.045, .17], spacing: [1.16, 1.33], eccentricity: [.004, .045], tilt: 5 },
  { name: '거대 행성계', innerOrbit: [.33, 1.0], spacing: [1.32, 1.85], eccentricity: [.025, .16], tilt: 12 },
  { name: '기울어진 편심계', innerOrbit: [.24, .75], spacing: [1.13, 1.47], eccentricity: [.15, .37], tilt: 39 },
  { name: '먼 얼음계', innerOrbit: [1.2, 2.6], spacing: [1.23, 1.59], eccentricity: [.01, .13], tilt: 10 },
] as const;

function between(random: () => number, [min, max]: readonly [number, number]) {
  return min + random() * (max - min);
}

function generatePlanets(count: number, code: string, name: string, luminosity: number, seed: number,
  binaryLayout?: { innerAxis: number; firstSlot: number; plane: Orbit; hostMassSolar?: number },
  hostMassSolar = Math.max(.12, luminosity ** .25),
) {
  const random = seededRandom(seed);
  const profileIndex = Math.floor(random() * architectures.length);
  const profile = architectures[profileIndex];
  const diskMass = .45 + 2.8 * random() ** 1.6;
  const gapSlot = 1 + Math.floor(random() * (count - 1));
  const plane = Math.round(random() * 360);
  let distance = binaryLayout?.innerAxis ?? Math.sqrt(luminosity) * between(random, profile.innerOrbit);
  let outerEdge = 0;
  let previousMassEarth = 0;

  const children = Array.from({ length: count }, (_, slot): Planet => {
    const sampledEccentricity = round(between(random, profile.eccentricity), 3);
    const eccentricity = binaryLayout ? Math.min(.08, sampledEccentricity) : sampledEccentricity;
    const gap = slot === gapSlot && profileIndex === 1 ? between(random, [2.4, 3.8]) : between(random, profile.spacing);
    let axis = round(slot === 0 ? distance : Math.max(distance, outerEdge * gap / (1 - eccentricity)), 4);
    const number = (binaryLayout?.firstSlot ?? 1) + slot;
    const materialRandom = seededRandom(seed ^ Math.imul(number, 0x9e3779b1));
    const bulk = samplePlanetBulk(materialRandom, luminosity / axis ** 2, diskMass);
    if (slot > 0) {
      // Five mutual Hill radii at the adjacent radial ranges.
      const hostMass = binaryLayout?.hostMassSolar ?? hostMassSolar;
      const hill = 2.5 * Math.cbrt((previousMassEarth + bulk.massEarth) / (3 * hostMass * 332946));
      const minimumAxis = (outerEdge + hill * distance) / Math.max(.12, 1 - eccentricity - hill);
      axis = Math.max(axis, Math.ceil(minimumAxis * 10000) / 10000);
    }
    const initialHours = round(5 * 18 ** materialRandom(), 1);
    const surfaceSeed = Math.floor(materialRandom() * 2147483647);
    const initialTilt = round(Math.acos(1 - 2 * materialRandom()) * 180 / Math.PI, 1);
    const orbit = {
      semiMajorAxisAu: axis, eccentricity,
      inclinationDegrees: binaryLayout?.plane.inclinationDegrees ?? round(random() * profile.tilt, 1),
      ascendingNodeDegrees: binaryLayout?.plane.ascendingNodeDegrees ?? Math.round(plane + random() * (profileIndex === 2 ? 180 : 34)) % 360,
      periapsisDegrees: Math.round(random() * 360), epochMeanAnomalyDegrees: Math.round(random() * 360),
    };
    const { periodHours, tiltDegrees, synchronous } = evolvedSpin(bulk, axis,
      binaryLayout?.hostMassSolar ?? hostMassSolar, initialHours, initialTilt);
    const azimuthDegrees = Math.round(materialRandom() * 360);
    const primeMeridianDegrees = Math.round(materialRandom() * 360);
    // In the orbit plane, body +Z maps to texture +X. Use the mean
    // substellar longitude, allowing orbital libration for eccentric paths.
    const phase = (orbit.periapsisDegrees + orbit.epochMeanAnomalyDegrees
      - azimuthDegrees - primeMeridianDegrees) * Math.PI / 180;
    const environment = derivePlanetEnvironment(bulk, luminosity, axis, surfaceSeed, periodHours, {
      eccentricity, tiltDegrees, substellar: synchronous ? [Math.sin(phase), 0, -Math.cos(phase)] : undefined,
    });
    const planet: Planet = {
      ...environment, bulk, id: 'p-' + number, name: name + ' ' + String.fromCharCode(97 + number),
      code: code + '-' + String(number).padStart(2, '0'),
      massEarth: bulk.massEarth, radiusKm: bulk.radiusKm,
      orbit, spin: { tiltDegrees, azimuthDegrees, primeMeridianDegrees, periodHours },
    };
    distance = axis;
    outerEdge = distance * (1 + eccentricity);
    previousMassEarth = bulk.massEarth;
    return planet;
  });
  return { architecture: profile.name, planets: children };
}

function generateSystemBase(index: number, version: number) {
  const seed = 8675309 + Math.imul(index, 6619);
  const random = seededRandom(seed);
  const name = `${names[(index - 1) % names.length]} ${Math.ceil(index / names.length)}`;
  const code = `S${String(index).padStart(3, '0')}`;
  const origin = armPosition(index % 4, random(), (random() - .5) * 1.8, (random() - .5) * 1300);
  const spectral = starClasses[Math.floor(random() * starClasses.length)];
  const centralStar: Star = {
    ...star, name: `${name} A`, type: spectral.type,
    massSolar: round(spectral.mass * (.93 + random() * .14)),
    radiusSolar: round(spectral.radius * (.91 + random() * .18)),
    temperatureK: Math.round(spectral.temperature * (.97 + random() * .06)),
    ageGyr: round(1.2 + random() * 6, 1),
    photosphere: { ...star.photosphere, spin: {
      tiltDegrees: round(random() * 28, 1), azimuthDegrees: Math.round(random() * 360),
      primeMeridianDegrees: 0, periodHours: Math.round(170 + random() * 950),
    } },
  };
  const luminosity = luminosityOf(centralStar);
  random(); // Keep the count at its original seed position so existing planet links still resolve.
  const count = 3 + Math.floor(random() * 4);
  const system = { id: code.toLowerCase(), name, code, position: origin, star: centralStar, luminosity, generation: { version, seed } };
  return { system, count, planetSeed: 23017 + Math.imul(index, 27449), binaryChance: spectral.binaryChance };
}

function generateSystem(index: number) {
  const { system, count, planetSeed } = generateSystemBase(index, 1);
  return { ...system, ...generatePlanets(count, system.code, system.name, system.luminosity, planetSeed, undefined, system.star.massSolar) };
}

function generateReferenceBinary(index: number): StarSystem {
  const { system } = generateSystemBase(index, 1);
  const primary = system.star;
  const { seed } = system.generation;
  const random = seededRandom(seed);
  const companion: Star = {
    ...primary, id: 'star-b', name: `${system.name} B`, type: 'K형 주계열성',
    massSolar: round(between(random, [.68, .75])), radiusSolar: round(between(random, [.65, .73])),
    temperatureK: Math.round(between(random, [4450, 4700])),
  };
  const orbit: Orbit = {
    semiMajorAxisAu: round(between(random, [.52, .60]), 3), eccentricity: .03,
    inclinationDegrees: 3, ascendingNodeDegrees: 32, periapsisDegrees: 12,
    epochMeanAnomalyDegrees: Math.round(random() * 360),
  };
  const primaryLuminosity = luminosityOf(primary);
  const luminosity = primaryLuminosity + luminosityOf(companion);
  const inner = generatePlanets(1, system.code, system.name, primaryLuminosity, seed + 1,
    { innerAxis: orbit.semiMajorAxisAu * .13, firstSlot: 1, plane: orbit, hostMassSolar: primary.massSolar }).planets[0];
  inner.orbitCenter = 'primary';
  const outer = generatePlanets(3, system.code, system.name, luminosity, seed + 2,
    { innerAxis: orbit.semiMajorAxisAu * 3.8, firstSlot: 2, plane: orbit, hostMassSolar: primary.massSolar + companion.massSolar }).planets;
  return { ...system, star: primary, binary: { companion, orbit }, luminosity,
    architecture: '쌍성계', planets: [inner, ...outer] };
}

function generateCompanion(primary: Star, name: string, random: () => number): Star {
  const mass = round(primary.massSolar * between(random, [Math.max(.22, .1 / primary.massSolar), 1]), 3);
  const index = companionSequence.findIndex(entry => entry.mass > mass);
  const lower = companionSequence[index - 1];
  const upper = companionSequence[index];
  const weight = (mass - lower.mass) / (upper.mass - lower.mass);
  return {
    ...primary, id: 'star-b', name: `${name} B`, massSolar: mass,
    type: weight < .5 ? lower.type : upper.type,
    radiusSolar: round(lower.radius + weight * (upper.radius - lower.radius), 3),
    temperatureK: Math.round(lower.temperature + weight * (upper.temperature - lower.temperature)),
    photosphere: { ...primary.photosphere, spin: {
      tiltDegrees: round(random() * 30, 1), azimuthDegrees: Math.round(random() * 360),
      primeMeridianDegrees: Math.round(random() * 360), periodHours: Math.round(between(random, [170, 1120])),
    } },
  };
}

function generateExpandedSystem(index: number): StarSystem {
  const { system, count, planetSeed, binaryChance } = generateSystemBase(index, 2);
  const { star: primary, name, code } = system;
  const random = seededRandom(system.generation.seed ^ 0x6f3b126d);
  if (random() >= binaryChance) {
    return { ...system, ...generatePlanets(count, code, name, system.luminosity, planetSeed, undefined, primary.massSolar) };
  }

  const companion = generateCompanion(primary, name, random);
  const separation = .12 * (30 / .12) ** random();
  const orbit: Orbit = {
    semiMajorAxisAu: round(separation, 4),
    eccentricity: round(.58 * (1 - Math.exp(-separation / .9)) * random(), 3),
    inclinationDegrees: round(Math.acos(1 - 2 * random()) * 180 / Math.PI, 1),
    ascendingNodeDegrees: Math.floor(random() * 360),
    periapsisDegrees: Math.floor(random() * 360), epochMeanAnomalyDegrees: Math.floor(random() * 360),
  };
  const bounds = binaryStabilityLimits(orbit, primary.massSolar, companion.massSolar);
  const luminosity = system.luminosity + luminosityOf(companion);
  const wantsOuter = separation < 1.5 || (separation < 8 && random() < .35);

  // Leave a margin at each empirical boundary and enforce it at the closest
  // or farthest point of each elliptic orbit, as appropriate.
  const maxPrimaryApoapsis = .8 * bounds.primaryOuterAu;
  const minPrimaryAxis = 6 * primary.radiusSolar * solarRadiusAu;
  const innerAxis = Math.max(minPrimaryAxis, Math.min(.7 * maxPrimaryApoapsis,
    Math.sqrt(system.luminosity) * between(random, [.12, .5])));
  const inner = (!wantsOuter || random() < .55) && innerAxis * 1.08 < maxPrimaryApoapsis
    ? generatePlanets(Math.min(count, wantsOuter ? 2 : 4), code, name, system.luminosity, planetSeed,
      { innerAxis, firstSlot: 1, plane: orbit, hostMassSolar: primary.massSolar }).planets
      .filter(({ orbit }) => orbit.semiMajorAxisAu * (1 + orbit.eccentricity) <= maxPrimaryApoapsis)
      .map((planet): Planet => ({ ...planet, orbitCenter: 'primary' }))
    : [];
  const outer = wantsOuter || inner.length === 0
    ? generatePlanets(Math.max(2, count - inner.length), code, name, luminosity, planetSeed + 1,
      { innerAxis: bounds.circumbinaryInnerAu * between(random, [1.35, 1.75]), firstSlot: inner.length + 1,
        plane: orbit, hostMassSolar: primary.massSolar + companion.massSolar }).planets
    : [];
  return { ...system, binary: { companion, orbit }, luminosity, architecture: '쌍성계', planets: [...inner, ...outer] };
}

export const orionSystem: StarSystem = {
  id: 'orion', name: '오리온', code: 'ORI', position: armPosition(1, .45, -.3, 55),
  star, luminosity: luminosityOf(star), planets, architecture: '혼성 행성계',
};

export const systems: readonly StarSystem[] = [
  orionSystem,
  {
    id: 'noctis', name: blackHole.name, code: 'BH-001', position: armPosition(2, .15, .55, -280),
    blackHole, luminosity: 0, planets: [], architecture: '블랙홀',
  },
  ...Array.from({ length: 63 }, (_, index) => generateSystem(index + 1)),
  generateReferenceBinary(64),
  ...Array.from({ length: 64 }, (_, index) => generateExpandedSystem(index + 65)),
];

// Previews use the same epoch and stellar distances as the live scene.
// The single-star periapsis bound excludes permanently dark shells.
for (const system of systems) {
  if (!system.star || system === orionSystem) continue;
  const states = createSystemSimulation(system).stateAt(0);
  const sources = (system.binary ? [system.star, system.binary.companion] : [system.star])
    .map(body => ({ wind: stellarWind(body), position: states.get(body.id)!.position }));
  for (const planet of system.planets) {
    const [x, y, z] = states.get(planet.id)!.position;
    const periapsis = planet.orbit.semiMajorAxisAu * (1 - planet.orbit.eccentricity);
    const flux = { pressure: 0, coupled: 0, transient: 0 };
    for (const { wind, position: [a, b, c] } of sources) {
      addWind(flux, wind, Math.hypot(x - a, y - b, z - c) / auInSceneUnits, 0);
    }
    planet.windAtEpoch = { ...flux, maximum: system.binary ? Infinity : maximumWind(sources[0].wind, periapsis) };
  }
}

export function distanceFromOrion(system: StarSystem) {
  return Math.hypot(...system.position.map((coordinate, axis) => coordinate - orionSystem.position[axis]));
}
