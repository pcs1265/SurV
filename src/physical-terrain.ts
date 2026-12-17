import { localTemperature, substances, surfacePhase, volatileSpecies, type PhysicalSurface } from './planet-formation';
import { fractalNoise, mix, noise } from './spherical-noise';
import type { Vec3 } from './space-scene';

const clamp = (x: number) => Math.max(0, Math.min(1, x));
const smooth = (a: number, b: number, value: number) => {
  const t = clamp((value - a) / (b - a)); return t * t * (3 - 2 * t);
};

export function physicalElevation(model: PhysicalSurface, seed: number, x: number, y: number, z: number) {
  const warp = noise(x * 3, y * 3, z * 3, seed + 71) - .5;
  return fractalNoise(x + .31 * warp, y - .22 * warp, z + .17 * warp, seed, 3.7)
    + .055 * (noise(x * 25, y * 25, z * 25, seed + 193) - .5) - model.seaLevel;
}

// The weather model and the albedo/relief/liquid texture share this exact geography.
export function physicalSurfacePoint(model: PhysicalSurface, seed: number, x: number, y: number, z: number, elevation?: number) {
  const e = elevation ?? physicalElevation(model, seed, x, y, z);
  const temperature = localTemperature(model, y, e);
  const liquid = model.liquid && surfacePhase(model.liquid, temperature, model.pressureBar) === 'liquid'
    ? 1 - smooth(-.008, .008, e) : 0;
  return { elevation: e, temperature, liquid };
}

export function physicalMaterial(model: PhysicalSurface, seed: number, x: number, y: number, z: number,
  elevation: number, grain: number, mountain: number, impact: number) {
  const point = physicalSurfacePoint(model, seed, x, y, z, elevation);
  const local = noise(x * 8, y * 8, z * 8, seed + 279);
  const oxidation = clamp(model.oxidation + .55 * (local - .5));
  const dust = clamp((1 - model.activity) * (.55 + .65 * local));
  const metal = model.ironFraction;
  const rock: Vec3 = [mix(104, 151, oxidation), mix(104, 82, oxidation), mix(108, 57, oxidation)];
  const shade = .69 + .42 * local + .12 * grain - .28 * metal + .15 * dust - .12 * mountain;
  const frostWeights = volatileSpecies.map(species => {
    const amount = model.volatileInventory[species] * (1.45 - .75 * smooth(-.08, .18, elevation))  + .3 * model.iceFraction * model.volatileInventory[species];
    return surfacePhase(species, point.temperature, model.pressureBar) === 'solid'
      ? clamp((amount - .035) * 2.8) * smooth(.12, .67, local + .32 * Math.abs(y)) : 0;
  });
  const totalFrost = frostWeights.reduce((a, b) => a + b, 0);
  const ice = Math.min(1, totalFrost);
  const liquid = point.liquid;
  const vegetation = (model.biosphere ?? 0) * smooth(273, 290, point.temperature)
    * (1 - smooth(307, 327, point.temperature)) * smooth(.27, .67, local) * (1 - ice);
  const plantColor = [48, 98, 56];
  const color = rock.map((channel, i) => {
    const iceColor = totalFrost > 0 ? volatileSpecies.reduce((sum, species, j) => sum + substances[species].ice[i] * frostWeights[j], 0) / totalFrost : 0;
    const liquidColor = model.liquid ? substances[model.liquid].liquid[i] * (.85 + .35 * smooth(-.2, 0, elevation)) : 0;
    return Math.round(255 * clamp(mix(mix(mix(channel * shade, plantColor[i] * (.85 + .25 * local), vegetation), iceColor * (.83 + .22 * local), ice), liquidColor, liquid) / 255));
  });
  const height = clamp((.11 + .32 * Math.max(0, elevation) + .24 * mountain * model.activity
    + .035 * (local - .5) + impact * (1 - model.activity)) * model.reliefScale);
  return { color, height: mix(height, .075 * model.reliefScale, liquid), liquid,
    roughness: .72 + .64 * local };
}
