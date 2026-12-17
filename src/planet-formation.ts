import type { Planet } from './planets';
import type { PlanetAtmosphere } from './atmosphere';
import type { Vec3 } from './space-scene';
import { annualMeanInsolation, latitudeInsolation, meanOrbitalFlux } from './planet-insolation';

const clamp = (x: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, x));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const logistic = (x: number) => 1 / (1 + Math.exp(-x));
export const volatileSpecies = ['water', 'methane', 'ammonia', 'carbonDioxide'] as const;
export type Volatile = typeof volatileSpecies[number];
export type Volatiles = Record<Volatile, number>;

// Triple/critical points (K, bar) and approximate latent heats (kJ/mol).
// Pure-substance equilibrium, not a mixture equation of state.
export const substances = {
  water: { triple: 273.16, bar: .0061166, critical: 647.1, solidHeat: 51.1, liquidHeat: 44.9, index: 1.333, ice: [205, 226, 235], liquid: [22, 67, 105] },
  methane: { triple: 90.69, bar: .1169, critical: 190.6, solidHeat: 9.7, liquidHeat: 8.5, index: 1.29, ice: [207, 218, 226], liquid: [54, 73, 85] },
  ammonia: { triple: 194.95, bar: .06060, critical: 405.4, solidHeat: 31.2, liquidHeat: 23.5, index: 1.325, ice: [226, 223, 205], liquid: [77, 92, 99] },
  carbonDioxide: { triple: 216.59, bar: 5.185, critical: 304.13, solidHeat: 26.1, liquidHeat: 16.7, index: 1.23, ice: [234, 231, 226], liquid: [105, 112, 119] },
} as const;

export function saturationBar(species: Volatile, kelvin: number) {
  const s = substances[species];
  if (kelvin >= s.critical) return Infinity;
  const heat = kelvin < s.triple ? s.solidHeat : s.liquidHeat;
  return s.bar * Math.exp(heat / .008314 * (1 / s.triple - 1 / Math.max(1, kelvin)));
}

export function surfacePhase(species: Volatile, kelvin: number, pressureBar: number): 'solid' | 'liquid' | 'vapor' {
  const s = substances[species];
  if (kelvin < s.triple) return 'solid';
  if (kelvin >= s.critical || pressureBar < s.bar || pressureBar < saturationBar(species, kelvin)) return 'vapor';
  return 'liquid';
}

export interface PlanetBulk {
  massEarth: number;
  radiusKm: number;
  ironFraction: number;
  iceFraction: number;
  envelopeFraction: number;
  volatileInventory: Volatiles;
  outgassing: number;
  activity: number;
  atmosphereRetention: number;
  oxidation: number;
}

// Rendering inputs derived from composition and the solved reference climate.
// The renderer's terrain enum is a storage/mesh compatibility selector only.
export interface PhysicalSurface {
  version: 1;
  meanTemperatureK: number;
  pressureBar: number;
  temperatureContrast: number;
  latitudeInsolation?: readonly number[];
  ironFraction: number;
  iceFraction: number;
  oxidation: number;
  activity: number;
  volatileInventory: Volatiles;
  liquid?: Volatile;
  liquids: readonly Volatile[];
  biosphere?: number;
  seaLevel: number;
  reliefScale: number;
  gasColor: Vec3;
  bandScale: number;
}

export function samplePlanetBulk(random: () => number, incidentFlux: number, diskMass: number): PlanetBulk {
  const flux = Math.max(1e-6, incidentFlux);
  // The snow-line proxy is a formation reservoir, not the current surface phase.
  const coldReservoir = logistic(-1.1 * Math.log(flux / .12) + 2 * (random() - .5));
  const coreMass = clamp(.09 * 10 ** (2.55 * random()) * diskMass ** .65, .07, 45);
  const ironFraction = lerp(.14, .66, random()) * (1 - .55 * coldReservoir);
  const iceFraction = .66 * coldReservoir * random() * (1 - ironFraction);
  const gasSupply = logistic((Math.log(coreMass / 5) + .65 * Math.log(diskMass) + coldReservoir) * 2);
  const escapePenalty = logistic(Math.log(coreMass / Math.sqrt(flux)) * 2);
  const retained = clamp(.96 * gasSupply * escapePenalty * random() ** .48, 0, .94);
  const massEarth = Math.min(500, coreMass / (1 - retained));
  const envelopeFraction = 1 - coreMass / massEarth;
  const solidRadius = 6371 * coreMass ** .265 * (1 - .29 * ironFraction + .55 * iceFraction);
  // Smooth inflation and saturation approximate the solid-to-envelope transition.
  const envelopeRadius = 69000 * (1 - Math.exp(-massEarth / 42)) ** .46;
  const radiusKm = Math.round(lerp(solidRadius, Math.max(solidRadius, envelopeRadius),
    clamp((envelopeFraction / .65) ** .55)));
  const activity = clamp(.13 + .43 * random() + .22 * Math.log1p(coreMass) - .11 * iceFraction);
  const atmosphereRetention = logistic(2.1 * Math.log(massEarth / Math.max(.08, radiusKm / 6371) / flux ** .15));
  const reservoir = (.012 + .8 * coldReservoir) * random() ** 1.35;
  return {
    massEarth, radiusKm, ironFraction, iceFraction, envelopeFraction, activity, atmosphereRetention,
    oxidation: random(), outgassing: 10 ** (-7.8 + 3.4 * random()) * (.25 + activity),
    volatileInventory: {
      water: clamp(reservoir * (.35 + random()) + .025 * random()),
      methane: clamp(coldReservoir * random() ** 2 * .52),
      ammonia: clamp(coldReservoir * random() ** 2 * .30),
      carbonDioxide: clamp((.06 + .6 * coldReservoir) * random() ** 1.4),
    },
  };
}

function compositionFromPartials(partials: Record<PlanetAtmosphere['composition'][number]['gas'], number>) {
  const entries = Object.entries(partials) as [PlanetAtmosphere['composition'][number]['gas'], number][];
  const pressure = entries.reduce((sum, [, value]) => sum + value, 0);
  return { pressure, composition: entries.filter(([, value]) => value > 0)
    .map(([gas, value]) => ({ gas, percent: 100 * value / pressure })) };
}

export function localTemperature(model: PhysicalSurface, latitudeSin: number, elevation: number) {
  const anomaly = model.latitudeInsolation ? latitudeInsolation(model.latitudeInsolation, latitudeSin) - 1 : 1 / 3 - latitudeSin ** 2;
  return Math.max(1, model.meanTemperatureK + model.temperatureContrast * anomaly - 55 * Math.max(0, elevation));
}

// Invert the liquid saturation curve once per surface.
export function liquidMaximumTemperature(species: Volatile, pressureBar: number) {
  const s = substances[species];
  if (pressureBar < s.bar) return 0;
  const inverse = 1 / s.triple - .008314 / s.liquidHeat * Math.log(pressureBar / s.bar);
  return inverse <= 0 ? s.critical : Math.min(s.critical, 1 / inverse);
}

export function potentialLiquids(model: PhysicalSurface) {
  const latitudes = Array.from({ length: 33 }, (_, i) => i / 32);
  const cold = Math.min(...latitudes.map(y => localTemperature(model, y, .75)));
  const hot = Math.max(...latitudes.map(y => localTemperature(model, y, 0)));
  return volatileSpecies.filter(species => model.volatileInventory[species] > .002
    && hot >= substances[species].triple
    && liquidMaximumTemperature(species, model.pressureBar) > Math.max(cold, substances[species].triple))
    .sort((a, b) => model.volatileInventory[b] - model.volatileInventory[a]);
}

export function physicalSurfaceModel(bulk: PlanetBulk, temperature: number, pressureBar: number, periodHours: number, biosphere = 0, tiltDegrees = 23.4): PhysicalSurface {
  const gas = bulk.envelopeFraction >= .12;
  const inventory = bulk.volatileInventory;
  const model: PhysicalSurface = {
    version: 1, meanTemperatureK: temperature, pressureBar,
    temperatureContrast: temperature * (gas ? .07 : .12 + .36 / (1 + pressureBar ** .45)),
    latitudeInsolation: annualMeanInsolation(tiltDegrees),
    ironFraction: bulk.ironFraction, iceFraction: bulk.iceFraction, oxidation: bulk.oxidation,
    activity: bulk.activity, volatileInventory: inventory, liquids: [], biosphere,
    seaLevel: .28, reliefScale: .55 + .65 * bulk.activity,
    gasColor: [lerp(183, 89, inventory.methane), lerp(132, 181, inventory.methane), lerp(93, 209, inventory.methane)],
    bandScale: clamp(Math.sqrt(18 / Math.max(3, periodHours)), .35, 2.3),
  };
  if (!gas) {
    model.liquids = potentialLiquids(model);
    model.liquid = model.liquids[0];
  }
  if (model.liquid) model.seaLevel = .30 + .40 * Math.sqrt(inventory[model.liquid]);
  return model;
}

const volatileNames: Record<Volatile, string> = { water: '물', methane: '메탄', ammonia: '암모니아', carbonDioxide: '이산화탄소' };

export function characterizeSurface(bulk: PlanetBulk, model: PhysicalSurface) {
  const gas = bulk.envelopeFraction >= .12;
  const { meanTemperatureK: temperature, pressureBar, volatileInventory: inventory } = model;
  const frozenSpecies = gas ? [] : volatileSpecies.filter(species => inventory[species] > .035
    && [0, .25, .5, .75, 1].some(y => surfacePhase(species, localTemperature(model, y, 0), pressureBar) === 'solid'));
  const characteristics = gas ? ['기체 외피', ...(temperature < 180 ? ['저온'] : temperature > 700 ? ['고온'] : [])]
    : [bulk.ironFraction > .42 ? '금속 풍부' : '암석질',
      ...model.liquids.map(species => volatileNames[species] + ' 액체층'),
      ...(frozenSpecies.length ? ['얼음 분포'] : []), ...(pressureBar < .01 ? ['희박 대기'] : []),
      ...(temperature > 700 ? ['고온'] : []), ...(bulk.activity > .75 ? ['지질 활동'] : []),
      ...(model.biosphere ? ['생물권'] : [])];
  const resources = gas ? ['수소', '헬륨'] : ['규산염', ...(bulk.ironFraction > .15 ? ['철'] : [])];
  if (!gas) for (const species of model.liquids) resources.push(volatileNames[species]);
  if (!gas) for (const species of frozenSpecies) resources.push(volatileNames[species] + ' 얼음');
  if (model.biosphere) resources.push('바이오매스');
  const terrain = gas ? 'gas' as const : model.liquid ? 'ocean' as const : 'rock' as const;
  return {
    type: characteristics.join(' · '), terrain, resources,
    description: (gas ? '질량과 기체 외피에 의해 형성된 구름층입니다. ' : '조성, 복사 평형 및 휘발성 물질의 상변화로 지표가 형성됩니다. ')
      + characteristics.join(', ') + ' 특성이 관측됩니다.',
  };
}

export type PlanetEnvironment = Pick<Planet, 'type' | 'appearance' | 'description' | 'temperatureC' | 'bondAlbedo' | 'atmosphere' | 'resources'>;

export function derivePlanetEnvironment(bulk: PlanetBulk, luminosity: number, axisAu: number, seed: number, periodHours: number,
  orbitalClimate: { eccentricity: number; tiltDegrees: number } = { eccentricity: 0, tiltDegrees: 23.4 }): PlanetEnvironment {
  const flux = Math.max(1e-8, meanOrbitalFlux(luminosity, axisAu, orbitalClimate.eccentricity));
  const gas = bulk.envelopeFraction >= .12;
  const inventory = bulk.volatileInventory;
  const rockAlbedo = .08 + .20 * (1 - bulk.ironFraction) + .10 * bulk.oxidation;
  const gravityColumn = 1.15e6 * bulk.massEarth ** 2 / (bulk.radiusKm / 6371) ** 4;
  const inventoryPressure = clamp(gravityColumn * bulk.outgassing * bulk.atmosphereRetention, 1e-7, 180);
  const inertPressure = Math.max(1e-7, inventoryPressure * (.12 + .55 * (1 - bulk.activity)));
  const lightGas = bulk.atmosphereRetention ** 3 * bulk.envelopeFraction;
  const partialsAt = (kelvin: number) => compositionFromPartials(gas ? {
    hydrogen: .70, helium: .14, nitrogen: .001, argon: 0, oxygen: 0, ozone: 0,
    water: Math.min(.04 * inventory.water, saturationBar('water', kelvin)),
    methane: Math.min(.07 * inventory.methane, saturationBar('methane', kelvin)),
    ammonia: Math.min(.03 * inventory.ammonia, saturationBar('ammonia', kelvin)),
    carbonDioxide: Math.min(.002 * inventory.carbonDioxide, saturationBar('carbonDioxide', kelvin)),
  } : {
    hydrogen: inertPressure * lightGas, helium: inertPressure * lightGas * .16,
    nitrogen: inertPressure * (1 - .8 * lightGas), argon: inertPressure * .012, oxygen: 0, ozone: 0,
    water: Math.min(inventoryPressure * 4 * inventory.water, saturationBar('water', kelvin)),
    methane: Math.min(inventoryPressure * inventory.methane, saturationBar('methane', kelvin)),
    ammonia: Math.min(inventoryPressure * inventory.ammonia * .45, saturationBar('ammonia', kelvin)),
    carbonDioxide: Math.min(inventoryPressure * (bulk.activity + .15) * inventory.carbonDioxide, saturationBar('carbonDioxide', kelvin)),
  });
  let albedo = gas ? .32 : rockAlbedo, temperature = 278.3 * (flux * (1 - albedo)) ** .25;
  // Damped fixed-point iteration couples condensation, albedo and greenhouse opacity.
  for (let i = 0; i < 18; i++) {
    const { pressure, composition } = partialsAt(temperature);
    const greenhouse = composition.reduce((sum, { gas, percent }) => sum
      + (gas === 'carbonDioxide' ? 1.4 : gas === 'water' ? .85 : gas === 'methane' ? .65 : gas === 'hydrogen' ? .12 : 0)
      * percent / 100 * pressure, 0);
    const frozen = volatileSpecies.reduce((sum, species) =>
      sum + inventory[species] * logistic((substances[species].triple - temperature) / 22), 0);
    const nextAlbedo = gas ? clamp(.23 + .14 * frozen + .09 * bulk.oxidation, .1, .65)
      : clamp(lerp(rockAlbedo, .69, clamp(frozen)), .05, .82);
    albedo = lerp(albedo, nextAlbedo, .35);
    const equilibrium = 278.3 * (flux * (1 - albedo)) ** .25;
    const internal = gas ? 35 + 55 * bulk.activity : 8 + 15 * bulk.activity;
    const nextTemperature = (equilibrium ** 4 * (1 + .75 * Math.log1p(greenhouse)) + internal ** 4) ** .25;
    temperature = lerp(temperature, clamp(nextTemperature, 20, 3500), .35);
  }
  const { pressure, composition } = partialsAt(temperature);
  const pressureBar = Math.max(1e-7, pressure);
  const model = physicalSurfaceModel(bulk, temperature, pressureBar, periodHours, 0, orbitalClimate.tiltDegrees);
  const { terrain, type, description, resources } = characterizeSurface(bulk, model);
  const aerosolDepth = clamp(Math.log1p(pressureBar) * (.015 + .16 * bulk.activity) + (gas ? .07 : 0), 0, 1.6);
  const atmosphere: PlanetAtmosphere = { pressureBar, composition, optics: { aerosols: {
    scaleHeightRatio: .2 + .35 * bulk.activity, opticalDepth550: aerosolDepth,
    angstromExponent: lerp(-.2, 1.6, bulk.oxidation),
    singleScatteringAlbedo: gas ? [.94, .95, .96] : [.95, .91 - .1 * bulk.oxidation, .88 - .19 * bulk.oxidation],
    asymmetry: [.48, .55, .65],
  } } };
  return {
    type, appearance: { terrain, seed, physical: model,
      ...(model.liquid ? { liquidOptics: { refractiveIndex: substances[model.liquid].index, roughness: .09 } } : {}) }, description,
    temperatureC: Math.round((temperature - 273.15) * 10) / 10, bondAlbedo: albedo, atmosphere, resources,
  };
}
