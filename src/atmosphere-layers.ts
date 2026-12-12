import { auroraCurtainCount, initialAuroraState, initialCloudState, auroraWidth } from './atmosphere-simulation';
import type { AtmosphereLayer, AtmosphereOptics, PlanetAppearance } from './space-scene';
import { magneticAxis } from './space-weather';
import { mix, TAU } from './spherical-noise';
import { auroraMorphology, auroraLatitudeRange, quietOval } from './aurora-profile';

export const layerTextureWidth = 768;
export const layerTextureHeight = 384;
export const layerTextureChannels = 3;

export function orderedAtmosphereLayers(atmosphere?: Pick<AtmosphereOptics, 'layers'>) {
  return [...(atmosphere?.layers ?? [])].sort((a, b) => b.altitude - a.altitude);
}

export function createAtmosphereTexture(
  layers: readonly AtmosphereLayer[], planet: PlanetAppearance, width = layerTextureWidth, height = layerTextureHeight,
) {
  const { seed } = planet;
  const mask = new Uint8Array(width * height * layers.length * layerTextureChannels);
  const longitude = Array.from({ length: width }, (_, column) => {
    const angle = column * TAU / width;
    return { cos: Math.cos(angle), sin: Math.sin(angle) };
  });
  for (const [index, layer] of layers.entries()) {
    const layerSeed = seed + (index + 1) * 31337;
    const hydrogen = layer.kind === 'aurora' && layer.spectrum === 'hydrogen';
    const profile = auroraMorphology(hydrogen);
    const quiet = layer.kind === 'aurora' ? layer.quietFraction ?? 0 : 0;
    const arcs = layer.kind === 'aurora' && layer.intensity > 0 && quiet < 1 ? initialAuroraState(layerSeed, hydrogen) : undefined;
    if (layer.kind === 'aurora' && layer.intensity <= 0) continue;
    const clouds = layer.kind === 'cloud' ? initialCloudState(layer, layerSeed, planet) : undefined;
    const { tilt, azimuth } = magneticAxis(seed);
    const ct = Math.cos(tilt), st = Math.sin(tilt), ca = Math.cos(azimuth), sa = Math.sin(azimuth);
    for (let row = 0; row < height; row++) {
      const weatherRow = clouds ? row / (height - 1) * (clouds.height - 1) : 0;
      const top = Math.floor(weatherRow);
      const bottom = clouds ? Math.min(top + 1, clouds.height - 1) : 0;
      const latitude = (row / (height - 1) - .5) * Math.PI;
      const y = Math.sin(latitude);
      const horizontal = Math.cos(latitude);
      for (let column = 0; column < width; column++) {
        const { cos, sin } = longitude[column];
        const x = horizontal * cos;
        const z = horizontal * sin;
        const pixel = ((index * height + row) * width + column) * layerTextureChannels;
        let density = 0, diffuse = 0, nitrogen = 0;
        if (clouds) {
          const weatherColumn = column / width * clouds.width;
          const left = Math.floor(weatherColumn);
          const right = (left + 1) % clouds.width;
          const u = weatherColumn - left;
          const above = mix(clouds.data[(top * clouds.width + left) * 4], clouds.data[(top * clouds.width + right) * 4], u);
          const below = mix(clouds.data[(bottom * clouds.width + left) * 4], clouds.data[(bottom * clouds.width + right) * 4], u);
          density = mix(above, below, weatherRow - top) / 255;
        } else if (layer.kind === 'aurora') {
          // Convert the surface map's longitude and south-positive latitude to magnetic coordinates.
          const mx = ca * z - sa * x;
          const rotatedZ = sa * z + ca * x;
          const my = -ct * y + st * rotatedZ;
          const mz = st * y + ct * rotatedZ;
          const lon = Math.atan2(mx, mz);
          const lat = Math.asin(Math.min(1, Math.abs(my))) * 180 / Math.PI;
          if (arcs && Math.abs(lat - layer.latitude) < profile.cutoff) {
            let capActivity = 0;
            const u = ((lon / TAU + 1) % 1) * auroraWidth;
            const cell = Math.floor(u);
            const next = (cell + 1) % auroraWidth;
            for (let curtain = 0; curtain < auroraCurtainCount; curtain++) {
              const start = (curtain * 2 + Number(my >= 0)) * auroraWidth;
              const sample = (channel: number) => mix(arcs[(start + cell) * 4 + channel], arcs[(start + next) * 4 + channel], u - cell) / 255;
              const offset = lat - layer.latitude - profile.offsets[curtain] - (sample(0) * 2 - 1) * auroraLatitudeRange;
              const activity = sample(2);
              const width = profile.width + profile.widthActivity * activity;
              const strength = profile.strengths[curtain];
              const sheet = previewSheet(offset, width, height);
              const veil = previewSheet(offset, profile.diffuseWidth, height);
              const persistent = strength * sample(1) * profile.diffuseStrength;
              capActivity += strength * sample(1);
              density += strength * activity * sheet + (hydrogen ? 1 : .45) * persistent * veil;
              if (!hydrogen) {
                diffuse += (persistent + .09 * strength * activity) * veil;
                nitrogen += strength * sample(3) ** 2 * activity * sheet;
              }
            }
            const polarBlend = Math.max(0, Math.min(1, (mx * mx + mz * mz - .002) / .023));
            const capEnergy = profile.capStrength * mix(.18, Math.min(1, capActivity), polarBlend * polarBlend * (3 - 2 * polarBlend));
            density += capEnergy * previewSheet(lat - layer.latitude - profile.capOffset, profile.capWidth, height);
          }
          if (quiet > 0) {
            const oval = previewSheet(lat - layer.latitude, quietOval.width, height) * (.75 + .25 * mx);
            density = mix(density, oval, quiet);
            diffuse = mix(diffuse, oval * quietOval.red, quiet);
            nitrogen = mix(nitrogen, oval * quietOval.nitrogen, quiet);
          }
        }
        mask[pixel] = Math.round(Math.min(1, Math.max(0, density)) * 255);
        mask[pixel + 1] = Math.round(Math.min(1, diffuse) * 255);
        mask[pixel + 2] = Math.round(Math.min(1, nitrogen) * 255);
      }
    }
  }
  return mask;
}

function previewSheet(offset: number, width: number, height: number) {
  const filtered = Math.hypot(width, 180 / (height - 1) / Math.sqrt(6));
  return Math.exp(-((offset / filtered) ** 2)) * width / filtered;
}
