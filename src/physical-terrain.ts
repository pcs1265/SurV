import { condensedSupply, localTemperature, liquidMaximumTemperature, substances, volatileSpecies, type PhysicalSurface, type Volatile, type Volatiles } from './planet-formation';
import { fractalNoise, mix, noise } from './spherical-noise';
import { liquidF0 } from './liquid-reflection';

const clamp = (x: number) => Math.max(0, Math.min(1, x));
const smooth = (a: number, b: number, value: number) => {
  const t = clamp((value - a) / (b - a)); return t * t * (3 - 2 * t);
};
type LiquidLimit = { species: Volatile; maximum: number; level: number };
export function surfaceLiquidLimits(model: PhysicalSurface): LiquidLimit[] {
  return model.liquids.map(species => ({ species,
    maximum: liquidMaximumTemperature(species, model.pressureBar),
    level: .30 + .40 * Math.sqrt(condensedSupply(model, species)) - model.seaLevel,
  }));
}

function rawElevation(seed: number, x: number, y: number, z: number) {
  // Long-wavelength relief builds connected basins and continental shelves;
  // higher-frequency topography is a smaller perturbation, not separate islands.
  const warp = noise(x * 1.8, y * 1.8, z * 1.8, seed + 71) - .5;
  const a=x+.37*warp,b=y-.29*warp,c=z+.22*warp;
  const continental = fractalNoise(a,b,c,seed,1.65);
  const regional = fractalNoise(a,b,c,seed+97,4.3);
  const coast=fractalNoise(a,b,c,seed+193,16)-.5;
  const detail=fractalNoise(a,b,c,seed+311,47)-.5;
  return .77*continental+.23*regional+.052*coast+.014*detail;
}

export function physicalElevation(model: PhysicalSurface, seed: number, x: number, y: number, z: number) {
  return rawElevation(seed, x, y, z) - model.seaLevel;
}

export function physicalSurfacePoint(model: PhysicalSurface, seed: number, x: number, y: number, z: number,
  elevation?: number, limits = surfaceLiquidLimits(model)) {
  const e = elevation ?? physicalElevation(model, seed, x, y, z);
  const temperature = localTemperature(model, y, e);
  let liquid = 0, species: Volatile | undefined, score = 0;
  for (const limit of limits) {
    if (temperature < substances[limit.species].triple || temperature >= limit.maximum) continue;
    const coverage = 1 - smooth(-.008, .008, e - limit.level);
    if (coverage <= 0) continue;
    // Partition overlapping pure-substance lakes by locally available reservoirs.
    const localSupply = .65 + .7 * noise(x * 4, y * 4, z * 4, seed + 401 + volatileSpecies.indexOf(limit.species) * 79);
    const weight = coverage * condensedSupply(model, limit.species) * localSupply;
    if (weight > score) { liquid = coverage; species = limit.species; score = weight; }
  }
  return { elevation: e, temperature, liquid, species };
}

// Invert sublimation pressure at a species' actual atmospheric partial pressure.
// The 4 K transition is subpixel frost coverage, not a new phase boundary.
function frostTemperature(model: PhysicalSurface, species: Volatile) {
  const substance = substances[species];
  if (!model.vaporPartialBar) return substance.triple;
  const pressure = model.vaporPartialBar[species];
  if (!(pressure > 0)) return 0;
  const inverse = 1 / substance.triple - .008314 / substance.solidHeat * Math.log(pressure / substance.bar);
  return Math.min(substance.triple, inverse > 0 ? 1 / inverse : substance.triple);
}

export function surfaceFrostLimits(model: PhysicalSurface): Volatiles {
  return Object.fromEntries(volatileSpecies.map(species => [species, frostTemperature(model, species)])) as Volatiles;
}

function frostWeight(model: PhysicalSurface, species: Volatile, temperature: number, elevation: number, local: number, latitude: number, limits: Volatiles) {
  const limit = limits[species];
  if (temperature >= limit || temperature >= substances[species].triple) return 0;
  const inventory = condensedSupply(model, species);
  const amount = inventory * (1.45 - .75 * smooth(-.08, .18, elevation) + .3 * model.iceFraction);
  return clamp((amount - .035) * 2.8) * smooth(.12, .67, local + .32 * Math.abs(latitude))
    * (1 - smooth(limit - 4, limit, temperature));
}

export interface SurfaceSurvey { liquids: Volatiles; frost: Volatiles; liquidFraction: number; frostFraction: number; bareFraction: number; samples: number; }

// Fibonacci sphere: equal-area deterministic samples, independent of texture LOD.
// The static geometry is evaluated once and reused by the climate iteration.
export function prepareSurfaceSurvey(seed: number, samples = 384) {
  if (!Number.isInteger(samples) || samples < 1) throw new RangeError('Invalid surface sample count');
  return Array.from({ length: samples }, (_, i) => {
    const y = 1 - 2 * (i + .5) / samples, r = Math.sqrt(1 - y * y);
    const longitude = Math.PI * (3 - Math.sqrt(5)) * i;
    const x = r * Math.cos(longitude), z = r * Math.sin(longitude);
    return { x, y, z, raw: rawElevation(seed, x, y, z), local: noise(x * 8, y * 8, z * 8, seed + 279) };
  });
}

export function surveyPhysicalSurface(model: PhysicalSurface, seed: number, samples = 384,
  geometry = prepareSurfaceSurvey(seed, samples)): SurfaceSurvey {
  if (geometry.length !== samples || !Number.isInteger(samples) || samples < 1) throw new RangeError('Invalid surface sample count');
  const empty = (): Volatiles => ({ water: 0, methane: 0, ammonia: 0, carbonDioxide: 0 });
  const liquids = empty(), frost = empty();
  const limits = surfaceLiquidLimits(model), frostLimits = surfaceFrostLimits(model);
  let liquidFraction = 0, frostFraction = 0;
  for (const { x, y, z, raw, local } of geometry) {
    const point = physicalSurfacePoint(model, seed, x, y, z, raw - model.seaLevel, limits);
    if (point.species) liquids[point.species] += point.liquid / samples;
    liquidFraction += point.liquid / samples;
    const weights = volatileSpecies.map(species => frostWeight(model, species, point.temperature, point.elevation, local, y, frostLimits));
    const sum = weights.reduce((a, b) => a + b, 0);
    const scale = (1 - point.liquid) / Math.max(1, sum) / samples;
    frostFraction += sum * scale;
    volatileSpecies.forEach((species, index) => { frost[species] += weights[index] * scale; });
  }
  return { liquids, frost, liquidFraction, frostFraction, bareFraction: Math.max(0, 1 - liquidFraction - frostFraction), samples };
}

export function physicalMaterial(model: PhysicalSurface, seed: number, x: number, y: number, z: number,
  elevation: number, grain: number, mountain: number, impact: number, limits: LiquidLimit[], frostLimits = surfaceFrostLimits(model)) {
  const point = physicalSurfacePoint(model, seed, x, y, z, elevation, limits);
  const local = noise(x * 8, y * 8, z * 8, seed + 279);
  const oxidation = clamp(model.oxidation + .55 * (local - .5));
  const dust = clamp((1 - model.activity) * (.55 + .65 * local));
  const mineralDetail=fractalNoise(x,y,z,seed+577,24);
  const sediment=fractalNoise(x,y,z,seed+1249,6.4);
  const strata=fractalNoise(x,y,z,seed+1277,53);
  const ridge=1-Math.abs(2*noise(x*31,y*31,z*31,seed+629)-1);
  const shade = .63 + .38 * local + .20 * mineralDetail + .11 * grain - .28 * model.ironFraction + .15 * dust - .18 * mountain;
  const rock = [mix(94, 156, oxidation), mix(95, 90, oxidation), mix(101, 59, oxidation)];
  // Exposed sedimentary and mineral reflectance varies with deposit scale.
  const sedimentBrightness=.86+.29*sediment+.12*(strata-.5);
  let totalFrost = 0, red = 0, green = 0, blue = 0;
  for (const species of volatileSpecies) {
    const weight = frostWeight(model, species, point.temperature, elevation, local, y, frostLimits);
    if (weight <= 0) continue;
    totalFrost += weight;
    const color = substances[species].ice;
    red += color[0] * weight; green += color[1] * weight; blue += color[2] * weight;
  }
  const ice = Math.min(1, totalFrost);
  const iceColor = [red, green, blue];
  const liquid = point.liquid;
  const moistureClimate = noise(x*2.4,y*2.4,z*2.4,seed+791);
  const vegetation = (model.biosphere ?? 0) * smooth(273, 286, point.temperature)
    * (1 - smooth(310, 331, point.temperature)) * smooth(.17,.62,moistureClimate*.83+local*.17) * (1 - ice);
  const plantColor = [mix(35,70,1-moistureClimate),mix(76,110,moistureClimate),mix(30,54,moistureClimate)];
  const color = rock.map((channel, i) => {
    const frost = totalFrost > 0 ? iceColor[i] / totalFrost * (.83 + .22 * local) : 0;
    const depth = Math.max(0,(limits.find(l=>l.species===point.species)?.level ?? 0)-elevation);
    // Beer-Lambert-like attenuation of the bottom contribution. Deep liquid
    // approaches its material color; shallow shelves retain substrate signal.
    const liquidColor = point.species ? substances[point.species].liquid[i] * (.50+.42*Math.exp(-depth*11))
      + channel*.28*Math.exp(-depth*65) : 0;
    const ground = mix(channel * shade * sedimentBrightness, plantColor[i] * (.72 + .42 * mineralDetail), vegetation);
    return Math.round(255 * clamp(mix(mix(ground, frost, ice), liquidColor, liquid) / 255));
  });
  const height = clamp((.11 + .32 * Math.max(0, elevation) + .24 * mountain * model.activity
    + .035 * (local - .5) + .028*ridge*mountain*model.activity + impact * (1 - model.activity)) * model.reliefScale);
  return { color, height: mix(height, .075 * model.reliefScale, liquid), liquid,
    roughness: .72 + .64 * local, f0: point.species ? liquidF0(substances[point.species].index) : undefined };
}
