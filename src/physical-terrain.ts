import { localTemperature, liquidMaximumTemperature, substances, volatileSpecies, type PhysicalSurface, type Volatile } from './planet-formation';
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
    level: .30 + .40 * Math.sqrt(model.volatileInventory[species]) - model.seaLevel,
  }));
}

export function physicalElevation(model: PhysicalSurface, seed: number, x: number, y: number, z: number) {
  const warp = noise(x * 3, y * 3, z * 3, seed + 71) - .5;
  return fractalNoise(x + .31 * warp, y - .22 * warp, z + .17 * warp, seed, 3.7)
    + .055 * (noise(x * 25, y * 25, z * 25, seed + 193) - .5) - model.seaLevel;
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
    const weight = coverage * model.volatileInventory[limit.species] * localSupply;
    if (weight > score) { liquid = coverage; species = limit.species; score = weight; }
  }
  return { elevation: e, temperature, liquid, species };
}

export function physicalMaterial(model: PhysicalSurface, seed: number, x: number, y: number, z: number,
  elevation: number, grain: number, mountain: number, impact: number, limits: LiquidLimit[]) {
  const point = physicalSurfacePoint(model, seed, x, y, z, elevation, limits);
  const local = noise(x * 8, y * 8, z * 8, seed + 279);
  const oxidation = clamp(model.oxidation + .55 * (local - .5));
  const dust = clamp((1 - model.activity) * (.55 + .65 * local));
  const shade = .69 + .42 * local + .12 * grain - .28 * model.ironFraction + .15 * dust - .12 * mountain;
  const rock = [mix(104, 151, oxidation), mix(104, 82, oxidation), mix(108, 57, oxidation)];
  let totalFrost = 0, red = 0, green = 0, blue = 0;
  for (const species of volatileSpecies) {
    if (point.temperature >= substances[species].triple) continue;
    const inventory = model.volatileInventory[species];
    const amount = inventory * (1.45 - .75 * smooth(-.08, .18, elevation) + .3 * model.iceFraction);
    const weight = clamp((amount - .035) * 2.8) * smooth(.12, .67, local + .32 * Math.abs(y));
    if (weight <= 0) continue;
    totalFrost += weight;
    const color = substances[species].ice;
    red += color[0] * weight; green += color[1] * weight; blue += color[2] * weight;
  }
  const ice = Math.min(1, totalFrost);
  const iceColor = [red, green, blue];
  const liquid = point.liquid;
  const vegetation = (model.biosphere ?? 0) * smooth(273, 290, point.temperature)
    * (1 - smooth(307, 327, point.temperature)) * smooth(.27, .67, local) * (1 - ice);
  const plantColor = [48, 98, 56];
  const color = rock.map((channel, i) => {
    const frost = totalFrost > 0 ? iceColor[i] / totalFrost * (.83 + .22 * local) : 0;
    const liquidColor = point.species ? substances[point.species].liquid[i] * (.85 + .35 * smooth(-.2, 0, elevation)) : 0;
    const ground = mix(channel * shade, plantColor[i] * (.85 + .25 * local), vegetation);
    return Math.round(255 * clamp(mix(mix(ground, frost, ice), liquidColor, liquid) / 255));
  });
  const height = clamp((.11 + .32 * Math.max(0, elevation) + .24 * mountain * model.activity
    + .035 * (local - .5) + impact * (1 - model.activity)) * model.reliefScale);
  return { color, height: mix(height, .075 * model.reliefScale, liquid), liquid,
    roughness: .72 + .64 * local, f0: point.species ? liquidF0(substances[point.species].index) : undefined };
}
