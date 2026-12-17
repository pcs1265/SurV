import { condensedRadiusKm, interior, retainedEnvelope, boundaryDynamics, type BoundaryForcing } from './planet-dynamics';
import type { Planet } from './planets';
import { gases, type PlanetAtmosphere } from './atmosphere';
import type { Vec3 } from './space-scene';
import { annualMeanInsolation, latitudeInsolation, meanOrbitalFlux } from './planet-insolation';
import { partitionAtmosphere, type GasColumns } from './volatile-cycle';
import { prepareSurfaceSurvey, surveyPhysicalSurface, type SurfaceSurvey } from './physical-terrain';
import { solveClimate, type ClimateEnergy } from './planet-energy';

const clamp = (x: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, x));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const logistic = (x: number) => 1 / (1 + Math.exp(-x));
export const volatileSpecies = ['water', 'methane', 'ammonia', 'carbonDioxide'] as const;
export type Volatile = typeof volatileSpecies[number];
export type Volatiles = Record<Volatile, number>;

// Triple/critical points (K, bar) and approximate latent heats (kJ/mol).
// Pure-substance equilibrium, not a mixture equation of state.
export const substances = {
  water: { triple: 273.16, bar: .0061166, critical: 647.1, solidHeat: 51.1, liquidHeat: 44.9, index: 1.333, ice: [205, 226, 235], liquid: [12, 64, 136] },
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
  version: 2;
  body: ReturnType<typeof interior>;
  climate: ReturnType<typeof boundaryDynamics>;
  radiusKm: number;
  meanTemperatureK: number;
  pressureBar: number;
  temperatureContrast: number;
  latitudeInsolation?: readonly number[];
  obliquityDegrees?: number;
  ironFraction: number;
  iceFraction: number;
  oxidation: number;
  activity: number;
  volatileInventory: Volatiles;
  // Remaining condensed fraction of the accessible volatile reservoir.
  condensedInventory?: Volatiles;
  vaporPartialBar?: Volatiles;
  liquid?: Volatile;
  liquids: readonly Volatile[];
  biosphere?: number;
  seaLevel: number;
  reliefScale: number;
  gasColor: Vec3;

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
  const solidRadius = condensedRadiusKm(coreMass, ironFraction, iceFraction);
  // Shorter gas accretion windows for slowly assembling cores. The
  // fraction assembled before disk dispersal controls nebular capture.
  const earlyAssembly = 1 - Math.exp(-diskMass * (coreMass / 5) ** 2);
  const initial = coreMass * retained / (1-retained) * earlyAssembly;
  const envelope = retainedEnvelope(coreMass, solidRadius, initial, flux);
  const massEarth = Math.min(500, coreMass + envelope);
  const envelopeFraction = 1 - coreMass / massEarth;
  // Smooth inflation and saturation approximate the solid-to-envelope transition.
  const envelopeRadius = 69000 * (1 - Math.exp(-massEarth / 42)) ** .46;
  const radiusKm = Math.round(lerp(solidRadius, Math.max(solidRadius, envelopeRadius),
    clamp((envelopeFraction / .65) ** .55)));
  const activity = clamp(.13 + .43 * random() + .22 * Math.log1p(coreMass) - .11 * iceFraction);
  const atmosphereRetention = logistic(2.1 * Math.log(massEarth / Math.max(.08, radiusKm / 6371) / flux ** .15));
  // Light gases escape first. Scale the secondary volatile reservoir by
  // the ability of the stripped core to retain heavy molecules.
  const retention = logistic(3*Math.log(massEarth/(radiusKm/6371)/flux**.35*3));
  const reservoir = (.012 + .8 * coldReservoir) * random() ** 1.35;
  return {
    massEarth, radiusKm, ironFraction, iceFraction, envelopeFraction, activity, atmosphereRetention,
    oxidation: random(), outgassing: 10 ** (-7.8 + 3.4 * random()) * (.25 + activity),
    volatileInventory: {
      water: clamp(retention*(reservoir * (.35 + random()) + .025 * random())),
      methane: clamp(retention * coldReservoir * random() ** 2 * .52),
      ammonia: clamp(retention * coldReservoir * random() ** 2 * .30),
      carbonDioxide: clamp(retention * (.06 + .6 * coldReservoir) * random() ** 1.4),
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
  return Math.max(1, model.meanTemperatureK + model.temperatureContrast * anomaly - model.climate.lapse * 13000 * model.reliefScale * Math.max(0, elevation));
}

// A synchronously rotating surface sees fixed local flux. Redistribute
// a fraction of the incident power before taking the fourth root so the
// global emitted power stays unchanged even for a cold night hemisphere.
export function irradiatedTemperature(model: PhysicalSurface, x: number, y: number, z: number) {
  const direction = model.climate.substellar;
  if (!direction) return localTemperature(model,y,0);
  const cosine = Math.max(0,x*direction[0]+y*direction[1]+z*direction[2]);
  const transported = 1 - model.climate.directFraction;
  const internal = Math.min(model.meanTemperatureK,model.body.internalK) ** 4;
  return (internal + (model.meanTemperatureK**4-internal) * (transported + 4*(1-transported)*cosine)) ** .25;
}

// Invert the liquid saturation curve once per surface.
export function liquidMaximumTemperature(species: Volatile, pressureBar: number) {
  const s = substances[species];
  if (pressureBar < s.bar) return 0;
  const inverse = 1 / s.triple - .008314 / s.liquidHeat * Math.log(pressureBar / s.bar);
  return inverse <= 0 ? s.critical : Math.min(s.critical, 1 / inverse);
}

export function condensedSupply(model: PhysicalSurface, species: Volatile) {
  return (model.condensedInventory ?? model.volatileInventory)[species];
}

export function potentialLiquids(model: PhysicalSurface) {
  const latitudes = Array.from({ length: 33 }, (_, i) => i / 32);
  const sun = model.climate.substellar;
  const cold = sun ? irradiatedTemperature(model,-sun[0],-sun[1],-sun[2])
    : Math.min(...latitudes.map(y => localTemperature(model, y, .75)));
  const hot = sun ? irradiatedTemperature(model,...sun) : Math.max(...latitudes.map(y => localTemperature(model, y, 0)));
  const summer = hot + model.meanTemperatureK*.305*Math.abs(Math.sin((model.obliquityDegrees ?? 0)*Math.PI/180));
  return volatileSpecies.filter(species => condensedSupply(model, species) > .002 && summer >= substances[species].triple
    && liquidMaximumTemperature(species, model.pressureBar) > Math.max(cold, substances[species].triple))
    .sort((a, b) => condensedSupply(model, b) - condensedSupply(model, a));
}

export function physicalSurfaceModel(bulk: PlanetBulk, temperature: number, pressureBar: number, periodHours: number, biosphere = 0, tiltDegrees = 23.4,
  condensedInventory?: Volatiles, vaporPartialBar?: Volatiles, latitudeProfile = annualMeanInsolation(tiltDegrees),
  forcing: BoundaryForcing = {}): PhysicalSurface {
  const body = interior(bulk);
  const climate = boundaryDynamics(body, bulk.radiusKm, pressureBar, temperature, periodHours, forcing);
  const inventory = bulk.volatileInventory;
  const methane = forcing.composition?.find(entry=>entry.gas==='methane')?.percent ?? 0;
  const absorption = 1-Math.exp(-methane*pressureBar*30/body.gravity);
  const model: PhysicalSurface = {
    version: 2, body, climate, radiusKm: bulk.radiusKm, meanTemperatureK: temperature, pressureBar,
    temperatureContrast: climate.contrast,
    latitudeInsolation: latitudeProfile, obliquityDegrees: tiltDegrees,
    ironFraction: bulk.ironFraction, iceFraction: bulk.iceFraction, oxidation: bulk.oxidation,
    activity: bulk.activity, volatileInventory: inventory, condensedInventory, vaporPartialBar, liquids: [], biosphere,
    seaLevel: .28, reliefScale: body.reliefScale,
    gasColor: [lerp(193, 78, absorption), lerp(157, 171, absorption), lerp(122, 220, absorption)],
  };
  if (!body.buried) {
    model.liquids = potentialLiquids(model);
    model.liquid = model.liquids[0];
  }
  // A basin remains filled when its contents freeze or atmospheric
  // pressure drops below the triple point.
  const supply = Math.max(...volatileSpecies.map(species => condensedSupply(model,species)));
  model.seaLevel = .30 + .40 * Math.sqrt(supply);
  return model;
}

const volatileNames: Record<Volatile, string> = { water: '물', methane: '메탄', ammonia: '암모니아', carbonDioxide: '이산화탄소' };

export function characterizeSurface(bulk: PlanetBulk, model: PhysicalSurface, seed?: number, sampled?: SurfaceSurvey) {
  const gas = model.body.buried;
  const { meanTemperatureK: temperature, pressureBar } = model;
  const survey = !gas ? sampled ?? (seed !== undefined ? surveyPhysicalSurface(model, seed) : undefined) : undefined;
  const liquids = survey ? model.liquids.filter(species => survey.liquids[species] > .001) : model.liquids;
  const frozenSpecies = gas ? [] : volatileSpecies.filter(species => survey ? survey.frost[species] > .001
    : condensedSupply(model, species) > .035 && [0, .25, .5, .75, 1].some(y => surfacePhase(species, localTemperature(model, y, 0), pressureBar) === 'solid'));
  const characteristics = gas ? ['기체 외피', ...(model.climate.substellar ? ['조석 고정'] : []), ...(temperature < 180 ? ['저온'] : temperature > 700 ? ['고온'] : [])]
    : [bulk.ironFraction > .42 ? '금속 풍부' : '암석질',
      ...liquids.map(species => volatileNames[species] + ' 액체층'),
      ...(frozenSpecies.length ? ['얼음 분포'] : []), ...(pressureBar < .01 ? ['희박 대기'] : []),
      ...(temperature > 700 ? ['고온'] : []), ...(bulk.activity > .75 ? ['지질 활동'] : []),
      ...(model.climate.substellar ? ['조석 고정'] : []),
      ...(survey && survey.meltFraction > .001 ? ['용융 암석'] : []),
      ...(model.biosphere ? ['생물권'] : [])];
  const resources = gas ? ['수소', '헬륨'] : ['규산염', ...(bulk.ironFraction > .15 ? ['철'] : [])];
  if (!gas) for (const species of liquids) resources.push(volatileNames[species]);
  if (!gas) for (const species of frozenSpecies) resources.push(volatileNames[species] + ' 얼음');
  if (model.biosphere) resources.push('바이오매스');
  const terrain = gas ? 'gas' as const : model.liquid ? 'ocean' as const : 'rock' as const;
  return {
    type: characteristics.join(' · '), terrain, resources, survey,
    description: (gas ? '질량과 기체 외피에 의해 형성된 구름층입니다. ' : '조성, 복사 평형 및 휘발성 물질의 상변화로 지표가 형성됩니다. ')
      + characteristics.join(', ') + ' 특성이 관측됩니다.',
  };
}

export interface VolatileBudget {
  total: Volatiles;
  vapor: Volatiles;
  condensed: Volatiles;
  // Effective cold-trap temperature of the mixed reference atmosphere.
  coldTrapK: number;
}
export type PlanetEnvironment = Pick<Planet, 'type' | 'appearance' | 'description' | 'temperatureC' | 'bondAlbedo' | 'atmosphere' | 'resources'> & {
  volatileBudget?: VolatileBudget;
  surfaceSurvey?: SurfaceSurvey;
  climateEnergy?: ClimateEnergy;
};

function volatileMap(value: (species: Volatile) => number): Volatiles {
  return Object.fromEntries(volatileSpecies.map(species => [species, value(species)])) as Volatiles;
}

export function derivePlanetEnvironment(bulk: PlanetBulk, luminosity: number, axisAu: number, seed: number, periodHours: number,
  orbitalClimate: { eccentricity: number; tiltDegrees: number; substellar?: BoundaryForcing['substellar'] } = { eccentricity: 0, tiltDegrees: 23.4 }): PlanetEnvironment {
  const flux = Math.max(1e-8, meanOrbitalFlux(luminosity, axisAu, orbitalClimate.eccentricity));
  const body = interior(bulk);
  const gas = body.buried;
  const inventory = bulk.volatileInventory;
  const rockAlbedo = .08 + .20 * (1 - bulk.ironFraction) + .10 * bulk.oxidation;
  const gravityColumn = 1.15e6 * bulk.massEarth ** 2 / (bulk.radiusKm / 6371) ** 4;
  const inventoryPressure = clamp(gravityColumn * bulk.outgassing * bulk.atmosphereRetention, 1e-7, 180);
  const inertPressure = Math.max(1e-7, inventoryPressure * (.12 + .55 * (1 - bulk.activity)));
  const gravity = body.gravity;
  const kgPerBar = 1e5 / gravity;
  // A finite, accessible near-surface reservoir; inventory is a seeded
  // dimensionless abundance, not a bulk-planet mass fraction.
  const available: GasColumns = {
    hydrogen: body.hydrogen,
    helium: body.helium,
    nitrogen: inertPressure * kgPerBar,
    argon: inertPressure * .012 * kgPerBar,
    water: Math.max(50, inventoryPressure * 4) * inventory.water * kgPerBar,
    methane: Math.max(4, inventoryPressure) * inventory.methane * kgPerBar,
    ammonia: Math.max(2, inventoryPressure * .45) * inventory.ammonia * kgPerBar,
    carbonDioxide: Math.max(3, inventoryPressure * (bulk.activity + .15)) * inventory.carbonDioxide * kgPerBar,
  };
  const latitudeProfile = annualMeanInsolation(orbitalClimate.tiltDegrees);
  const coldAnomaly = orbitalClimate.substellar ? -1 : [...latitudeProfile].sort((a, b) => a - b)[6] - 1;
  const coldTrap = (kelvin: number, pressureHint: number) => Math.max(20, kelvin
    * (1 + (.12 + .36 / (1 + pressureHint ** .45)) * coldAnomaly));
  // Reference pressure at a common overlying mass column. The inventory
  // limits trace molecules and the local saturation curve caps their vapor.
  const deckPressure = gravity * 4200 / 1e5;
  const gasPhotosphere = (kelvin: number) => {
    const hydrogenMoles = body.hydrogen / gases.hydrogen.molarMass;
    const heliumMoles = body.helium / gases.helium.molarMass;
    const hydrogenBar = deckPressure * hydrogenMoles / (hydrogenMoles + heliumMoles);
    const mixed = compositionFromPartials({
      hydrogen: hydrogenBar, helium: deckPressure - hydrogenBar, nitrogen: .001*deckPressure, argon: 0, oxygen: 0, ozone: 0,
      water: Math.min(.04 * inventory.water * deckPressure, saturationBar('water', kelvin)),
      methane: Math.min(.07 * inventory.methane * deckPressure, saturationBar('methane', kelvin)),
      ammonia: Math.min(.03 * inventory.ammonia * deckPressure, saturationBar('ammonia', kelvin)),
      carbonDioxide: Math.min(.002 * inventory.carbonDioxide * deckPressure, saturationBar('carbonDioxide', kelvin)),
    });
    return { pressureBar: mixed.pressure, composition: mixed.composition };
  };
  const surfacePartition = (kelvin: number, pressureHint: number) =>
    partitionAtmosphere(available, volatileMap(species => saturationBar(species, coldTrap(kelvin, pressureHint))), gravity);
  const geometry = gas ? undefined : prepareSurfaceSurvey(seed, 384, body.plateCount);
  // Trace aerosol sources, in optical-depth units. Dust needs exposed
  // material and wind stress. Photochemical haze needs irradiated methane.
  const aerosolDepthAt = (model: PhysicalSurface, methaneBar: number, bare: number) => {
    const density = model.pressureBar * 1e5 / (model.climate.gasConstant*model.meanTemperatureK);
    const stress = density * (.1*model.climate.speed)**2;
    const dust = .22*bare*(1-bulk.activity)*stress/(stress+gravity);
    const haze = .68*(1-Math.exp(-methaneBar*100*Math.sqrt(flux)));
    return clamp(Math.log1p(model.pressureBar)*(.015+.16*bulk.activity) + dust + haze, 0, 1.6);
  };
  // Bolometric albedos are separate material priors, not a mean of sRGB
  // texels. The fractional geographic coverage is shared with the renderer.
  const iceAlbedo: Volatiles = { water: .65, methane: .62, ammonia: .55, carbonDioxide: .68 };
  const liquidAlbedo: Volatiles = { water: .07, methane: .10, ammonia: .10, carbonDioxide: .12 };
  const evaluate = (temperature: number, pressureHint: number) => {
    const partition = gas ? undefined : surfacePartition(temperature, pressureHint);
    const { pressureBar, composition } = partition ?? gasPhotosphere(temperature);
    const budget: VolatileBudget | undefined = partition ? {
      total: volatileMap(species => available[species] ?? 0),
      vapor: volatileMap(species => partition.vapor[species] ?? 0),
      condensed: volatileMap(species => partition.condensed[species] ?? 0),
      coldTrapK: coldTrap(temperature, pressureHint),
    } : undefined;
    const condensed = budget ? volatileMap(species => budget.total[species] > 0
      ? inventory[species] * budget.condensed[species] / budget.total[species] : 0) : undefined;
    const model = physicalSurfaceModel(bulk, temperature, pressureBar, periodHours, 0, orbitalClimate.tiltDegrees,
      condensed, partition ? volatileMap(species => partition.partialBar[species] ?? 0) : undefined, latitudeProfile,
      { composition, substellar: orbitalClimate.substellar });
    const survey = geometry ? surveyPhysicalSurface(model, seed, geometry.length, geometry) : undefined;
    const methaneBar = pressureBar * (composition.find(entry=>entry.gas==='methane')?.percent ?? 0)/100;
    const aerosolDepth = aerosolDepthAt(model, methaneBar, survey?.bareFraction ?? 0);
    const groundAlbedo = survey ? (survey.bareFraction-survey.meltFraction)*rockAlbedo + .10*survey.meltFraction + volatileSpecies.reduce((sum, species) =>
      sum + survey.frost[species] * iceAlbedo[species] + survey.liquids[species] * liquidAlbedo[species], 0)
      : clamp(.23 + .09 * bulk.oxidation + .14 * volatileSpecies.reduce((sum, species) =>
        sum + inventory[species] * logistic((substances[species].triple - temperature) / 22), 0), .1, .65);
    const scattered = .30 * (1 - Math.exp(-aerosolDepth));
    const albedo = clamp(scattered + (1 - scattered) * groundAlbedo, .03, .85);
    const greenhouse = composition.reduce((sum, { gas, percent }) => sum
      + (gas === 'carbonDioxide' ? 1.4 : gas === 'water' ? .85 : gas === 'methane' ? .65 : gas === 'ammonia' ? .5 : gas === 'hydrogen' ? .12 : 0)
      * percent / 100 * pressureBar, 0);
    return { pressureBar, composition, budget, model, survey, albedo, greenhouse, aerosolDepth };
  };
  const internal = body.internalK;
  const climate = solveClimate(flux, 278.3 * (flux * (1 - (gas ? .32 : rockAlbedo))) ** .25,
    gas ? deckPressure : inertPressure, internal, evaluate);
  const { temperatureK: temperature, energy: climateEnergy } = climate;
  const { pressureBar, composition, budget: volatileBudget, model, albedo, aerosolDepth } = climate.state;
  const { terrain, type, description, resources, survey } = characterizeSurface(bulk, model, seed, climate.state.survey);
  const atmosphere: PlanetAtmosphere = { pressureBar, composition, optics: { aerosols: {
    scaleHeightRatio: .2 + .35 * bulk.activity, opticalDepth550: aerosolDepth,
    angstromExponent: lerp(-.2, 1.6, bulk.oxidation),
    singleScatteringAlbedo: gas ? [.94, .95, .96] : [.95, .91 - .1 * bulk.oxidation, .88 - .19 * bulk.oxidation],
    asymmetry: [.48, .55, .65],
  } } };
  return {
    type, appearance: { terrain, seed, physical: model,
      ...(model.liquid ? { liquidOptics: { refractiveIndex: substances[model.liquid].index, roughness: .09 } } : {}) }, description,
    temperatureC: temperature - 273.15, bondAlbedo: albedo, atmosphere, resources, volatileBudget, surfaceSurvey: survey, climateEnergy,
  };
}
