import { auroraCurtainCount, initialAuroraState, weatherWidth } from './atmosphere-simulation';
import type { AtmosphereLayer, AtmosphereOptics } from './space-scene';
import { fractalNoise, hash, mix, noise, TAU } from './spherical-noise';
import { auroraBandOffsets, auroraBandStrengths, auroraLatitudeRange } from './aurora-profile';

export const layerTextureWidth = 768;
export const layerTextureHeight = 384;
export const layerTextureChannels = 3;

export function orderedAtmosphereLayers(atmosphere?: Pick<AtmosphereOptics, 'layers'>) {
  return [...(atmosphere?.layers ?? [])].sort((a, b) => b.altitude - a.altitude);
}

export function createAtmosphereTexture(
  layers: readonly AtmosphereLayer[], seed: number, width = layerTextureWidth, height = layerTextureHeight,
) {
  const mask = new Uint8Array(width * height * layers.length * layerTextureChannels);
  const longitude = Array.from({ length: width }, (_, column) => {
    const angle = column * TAU / width;
    return { angle, cos: Math.cos(angle), sin: Math.sin(angle) };
  });
  for (const [index, layer] of layers.entries()) {
    const layerSeed = seed + (index + 1) * 31337;
    const hydrogen = layer.kind === 'aurora' && layer.spectrum === 'hydrogen';
    const arcs = layer.kind === 'aurora' ? initialAuroraState(layerSeed, hydrogen) : undefined;
    const tilt = .12 + .12 * hash(11, 0, 0, seed);
    const azimuth = TAU * hash(12, 0, 0, seed);
    const ct = Math.cos(tilt), st = Math.sin(tilt), ca = Math.cos(azimuth), sa = Math.sin(azimuth);
    for (let row = 0; row < height; row++) {
      const latitude = (row / (height - 1) - .5) * Math.PI;
      const y = Math.sin(latitude);
      const horizontal = Math.cos(latitude);
      for (let column = 0; column < width; column++) {
        const { angle, cos, sin } = longitude[column];
        const x = horizontal * cos;
        const z = horizontal * sin;
        const pixel = ((index * height + row) * width + column) * layerTextureChannels;
        let density = 0, diffuse = 0, nitrogen = 0;
        if (layer.kind === 'cloud') {
          const warp = noise(x * 4, y * 4, z * 4, layerSeed - 1) - .5;
          const weather = fractalNoise(x + warp * .28, y * 1.8, z - warp * .3, layerSeed, 6);
          density = (weather - (.7 - layer.coverage * .37)) * 5;
        } else {
          // Convert the surface map's longitude and south-positive latitude to magnetic coordinates.
          const mx = ca * z - sa * x;
          const rotatedZ = sa * z + ca * x;
          const my = -ct * y + st * rotatedZ;
          const mz = st * y + ct * rotatedZ;
          const lon = Math.atan2(mx, mz);
          const lat = Math.asin(Math.min(1, Math.abs(my))) * 180 / Math.PI;
          if (arcs && Math.abs(lat - layer.latitude) < 16) {
            const u = ((lon / TAU + 1) % 1) * weatherWidth;
            const cell = Math.floor(u);
            const next = (cell + 1) % weatherWidth;
            for (let curtain = 0; curtain < auroraCurtainCount; curtain++) {
              const start = (curtain * 2 + Number(my >= 0)) * weatherWidth;
              const sample = (channel: number) => mix(arcs[(start + cell) * 4 + channel], arcs[(start + next) * 4 + channel], u - cell) / 255;
              const offset = lat - layer.latitude - auroraBandOffsets[curtain] - (sample(0) * 2 - 1) * auroraLatitudeRange;
              const activity = sample(2);
              const width = (hydrogen ? .23 : .15) + .12 * activity;
              const strength = auroraBandStrengths[curtain];
              const sheet = previewSheet(offset, width, height);
              density += strength * activity * sheet;
              diffuse += strength * sample(1) * previewSheet(offset, width * 2.8, height);
              nitrogen += strength * sample(3) ** 2 * activity * sheet;
            }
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
