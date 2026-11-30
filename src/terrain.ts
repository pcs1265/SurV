import { clamp } from './planets';
import type { PlanetAppearance } from './space-scene';

const TAU = 2 * Math.PI;
export const textureWidth = 768;
export const textureHeight = 384;
const mix = (a: number, b: number, weight: number) => a + (b - a) * weight;
const smooth = (value: number) => value * value * (3 - 2 * value);

function hash(x: number, y: number, z: number, seed: number) {
  let bits = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 1274126177) ^ seed;
  bits = Math.imul(bits ^ (bits >>> 13), 1274126177);
  return ((bits ^ (bits >>> 16)) >>> 0) / 4294967295;
}

function noise(x: number, y: number, z: number, seed: number) {
  const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z);
  const u = smooth(x - i), v = smooth(y - j), w = smooth(z - k);
  const a = mix(hash(i, j, k, seed), hash(i + 1, j, k, seed), u);
  const b = mix(hash(i, j + 1, k, seed), hash(i + 1, j + 1, k, seed), u);
  const c = mix(hash(i, j, k + 1, seed), hash(i + 1, j, k + 1, seed), u);
  const d = mix(hash(i, j + 1, k + 1, seed), hash(i + 1, j + 1, k + 1, seed), u);
  return mix(mix(a, b, v), mix(c, d, v), w);
}

function terrainNoise(x: number, y: number, z: number, seed: number, scale: number) {
  let value = 0;
  let amplitude = .54;
  for (let octave = 0; octave < 5; octave++) {
    value += amplitude * noise(x * scale, y * scale, z * scale, seed + octave * 17);
    scale *= 2.12;
    amplitude *= .48;
  }
  return value;
}

const palettes = {
  ocean: { deep: [17, 53, 92], shallow: [29, 123, 139], grass: [48, 113, 73], stone: [174, 153, 98], snow: [218, 234, 231] },
  desert: { dark: [85, 38, 37], light: [224, 145, 92], dust: [244, 186, 127] },
  gas: { dark: [61, 40, 103], light: [213, 183, 213], cloud: [251, 215, 184] },
  ice: { dark: [42, 90, 150], light: [186, 225, 237], fissure: [22, 58, 119] },
};

function paintPixel(buffer: Uint8Array, offset: number, low: number[], high: number[], weight: number, overlay = high, opacity = 0) {
  for (let channel = 0; channel < 3; channel++) {
    buffer[offset + channel] = Math.round(mix(mix(low[channel], high[channel], weight), overlay[channel], opacity));
  }
}

export function createTexture(planet: PlanetAppearance) {
  const texture = new Uint8Array(textureWidth * textureHeight * 4);
  const longitudes = Array.from({ length: textureWidth }, (_, column) => {
    const angle = column * TAU / textureWidth;
    return [Math.cos(angle), Math.sin(angle)];
  });
  const { seed } = planet;

  for (let row = 0; row < textureHeight; row++) {
    const latitude = (row / (textureHeight - 1) - .5) * Math.PI;
    const y = Math.sin(latitude);
    const radius = Math.cos(latitude);
    for (let column = 0; column < textureWidth; column++) {
      const x = radius * longitudes[column][0];
      const z = radius * longitudes[column][1];
      const offset = (row * textureWidth + column) * 4;
      const relief = terrainNoise(x, y, z, seed, 4.1);
      const grain = noise(x * 113, y * 113, z * 113, seed + 8);
      const clouds = terrainNoise(x + .4, y * 1.65, z - .8, seed + 26, 7.5);
      texture[offset + 3] = Math.round(clamp((clouds - .52) * 3.4, 0, .83) * 255);

      switch (planet.terrain) {
        case 'ocean': {
          const palette = palettes.ocean;
          const land = relief > .455;
          const frost = clamp((Math.abs(y) + relief * .21 - .88) * 8, 0, 1);
          const low = land ? palette.grass : palette.deep;
          const high = land ? palette.stone : palette.shallow;
          const weight = land ? clamp((relief - .47) * 4.4 + grain * .16, 0, 1) : clamp((relief - .32) * 5.8, 0, .76);
          paintPixel(texture, offset, low, high, weight, palette.snow, frost);
          break;
        }
        case 'desert': {
          const palette = palettes.desert;
          const dunes = Math.sin(y * 37 + relief * 27 + x * 4) * .055;
          paintPixel(texture, offset, palette.dark, palette.light, clamp(relief * 1.2 + dunes + grain * .11, 0, 1), palette.dust, clamp((clouds - .54) * 1.5, 0, 1));
          break;
        }
        case 'gas': {
          const palette = palettes.gas;
          const drift = clouds * .21 + relief * .11;
          const band = Math.sin((latitude + drift) * 22) * .22 + Math.sin((latitude + drift) * 61) * .105 + Math.sin((latitude + drift) * 144) * .069;
          paintPixel(texture, offset, palette.dark, palette.light, clamp(.53 + band + (relief - .5) * .75, 0, 1), palette.cloud, clamp((clouds - .47) * 1.1, 0, .55));
          break;
        }
        case 'ice': {
          const palette = palettes.ice;
          const fracture = Math.max(0, 1 - Math.abs(relief - .43) * 75) * .65;
          paintPixel(texture, offset, palette.dark, palette.light, clamp(relief * .95 + clouds * .75 + grain * .14, 0, 1), palette.fissure, fracture);
          break;
        }
      }
    }
  }
  return texture;
}
