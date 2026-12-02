import { auroraCurtainCount, initialAuroraState, weatherWidth } from './atmosphere-simulation';
import type { AtmosphereLayer, AtmosphereOptics } from './space-scene';
import { fractalNoise, hash, noise, TAU } from './spherical-noise';

export const layerTextureWidth = 768;
export const layerTextureHeight = 384;

export function orderedAtmosphereLayers(atmosphere?: Pick<AtmosphereOptics, 'layers'>) {
  return [...(atmosphere?.layers ?? [])].sort((a, b) => b.altitude - a.altitude);
}

export function createAtmosphereTexture(
  layers: readonly AtmosphereLayer[], seed: number, width = layerTextureWidth, height = layerTextureHeight,
) {
  const mask = new Uint8Array(width * height * layers.length);
  const longitude = Array.from({ length: width }, (_, column) => {
    const angle = column * TAU / width;
    return { angle, cos: Math.cos(angle), sin: Math.sin(angle) };
  });
  for (const [index, layer] of layers.entries()) {
    const layerSeed = seed + (index + 1) * 31337;
    const arcs = layer.kind === 'aurora' ? initialAuroraState(layerSeed) : undefined;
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
        let density: number;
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
          density = 0;
          if (arcs && Math.abs(lat - layer.latitude) < 21) {
            const cell = Math.round((lon / TAU + 1) * weatherWidth) % weatherWidth;
            for (let curtain = 0; curtain < auroraCurtainCount; curtain++) {
              const pixel = ((curtain * 2 + Number(my >= 0)) * weatherWidth + cell) * 4;
              const offset = lat - layer.latitude - (curtain - 1) * 5.5 - (arcs[pixel] / 255 * 2 - 1) * 9;
              const width = .7 + arcs[pixel + 1] / 255;
              density += arcs[pixel + 2] / 255 * Math.exp(-((offset / width) ** 2));
            }
          }
        }
        mask[((index * height + row) * width) + column] = Math.round(Math.min(1, Math.max(0, density)) * 255);
      }
    }
  }
  return mask;
}
