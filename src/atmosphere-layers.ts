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
    const phase = hash(index, 0, 1, seed) * TAU;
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
          const polePhase = phase + (y < 0 ? 1.7 : 0);
          const oval = layer.latitude + 2.9 * Math.sin(angle * 3 + polePhase)
            + 1.4 * Math.sin(angle * 11 - polePhase);
          const distance = Math.abs(latitude) * 180 / Math.PI - oval;
          const curtains = .24 + .76 * (.5 + .5 * Math.sin(angle * 23 + 2 * Math.sin(angle * 7 + polePhase))) ** 3;
          const arc = noise(x * 13, y * 13, z * 13, layerSeed);
          density = Math.exp(-((distance / 2.1) ** 2)) * curtains * (.3 + .7 * arc);
        }
        mask[((index * height + row) * width) + column] = Math.round(Math.min(1, Math.max(0, density)) * 255);
      }
    }
  }
  return mask;
}
