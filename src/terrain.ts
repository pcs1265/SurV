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
  ocean: [
    { deep: [17, 53, 92], shallow: [29, 123, 139], grass: [48, 113, 73], stone: [174, 153, 98], snow: [218, 234, 231] },
    { deep: [6, 56, 81], shallow: [51, 194, 177], grass: [94, 130, 73], stone: [229, 214, 164], snow: [231, 252, 250] },
    { deep: [46, 23, 88], shallow: [115, 87, 161], grass: [123, 84, 116], stone: [235, 179, 150], snow: [245, 225, 239] },
    { deep: [16, 61, 55], shallow: [81, 153, 124], grass: [96, 88, 54], stone: [190, 147, 93], snow: [220, 238, 207] },
  ],
  desert: [
    { dark: [85, 38, 37], light: [224, 145, 92], dust: [244, 186, 127] },
    { dark: [103, 75, 63], light: [240, 216, 157], dust: [251, 243, 214] },
    { dark: [46, 27, 63], light: [154, 107, 145], dust: [225, 184, 182] },
    { dark: [57, 45, 28], light: [183, 128, 51], dust: [237, 180, 76] },
  ],
  gas: [
    { dark: [61, 40, 103], light: [213, 183, 213], cloud: [251, 215, 184] },
    { dark: [31, 63, 117], light: [114, 194, 222], cloud: [196, 246, 227] },
    { dark: [98, 43, 24], light: [228, 160, 89], cloud: [255, 225, 164] },
    { dark: [45, 73, 61], light: [158, 196, 144], cloud: [227, 241, 189] },
  ],
  ice: [
    { dark: [42, 90, 150], light: [186, 225, 237], fissure: [22, 58, 119] },
    { dark: [32, 101, 112], light: [176, 246, 218], fissure: [12, 62, 76] },
    { dark: [97, 63, 116], light: [230, 201, 238], fissure: [45, 25, 90] },
    { dark: [98, 111, 124], light: [243, 241, 222], fissure: [61, 61, 106] },
  ],
  rock: [
    { dark: [20, 20, 28], light: [94, 74, 71], mineral: [242, 89, 33] },
    { dark: [35, 24, 41], light: [136, 99, 115], mineral: [237, 128, 82] },
    { dark: [26, 35, 43], light: [100, 137, 134], mineral: [178, 220, 131] },
    { dark: [47, 30, 21], light: [169, 119, 71], mineral: [251, 191, 74] },
  ],
};

function paintPixel(buffer: Uint8Array, offset: number, low: number[], high: number[], weight: number, overlay = high, opacity = 0) {
  for (let channel = 0; channel < 3; channel++) {
    buffer[offset + channel] = Math.round(mix(mix(low[channel], high[channel], weight), overlay[channel], opacity));
  }
}

export function createTexture(planet: PlanetAppearance, width = textureWidth, height = textureHeight) {
  const texture = new Uint8Array(width * height * 4);
  const longitudes = Array.from({ length: width }, (_, column) => {
    const angle = column * TAU / width;
    return [Math.cos(angle), Math.sin(angle)];
  });
  const { seed, surfaceVariant = 0 } = planet;
  const terrainScale = [4.1, 2.8, 5.4, 6.7][surfaceVariant];
  const coast = [.455, .39, .54, .49][surfaceVariant];
  const bandScale = [1, .54, .77, 1.32][surfaceVariant];

  for (let row = 0; row < height; row++) {
    const latitude = (row / (height - 1) - .5) * Math.PI;
    const y = Math.sin(latitude);
    const radius = Math.cos(latitude);
    for (let column = 0; column < width; column++) {
      const x = radius * longitudes[column][0];
      const z = radius * longitudes[column][1];
      const offset = (row * width + column) * 4;
      const relief = terrainNoise(x, y, z, seed, terrainScale);
      const grain = noise(x * 113, y * 113, z * 113, seed + 8);
      const clouds = terrainNoise(x + .4, y * 1.65, z - .8, seed + 26, 7.5);
      texture[offset + 3] = Math.round(clamp((clouds - .52) * 3.4, 0, .83) * 255);

      switch (planet.terrain) {
        case 'ocean': {
          const palette = palettes.ocean[surfaceVariant];
          const land = relief > coast;
          const frost = clamp((Math.abs(y) + relief * .21 - .88) * 8, 0, 1);
          const low = land ? palette.grass : palette.deep;
          const high = land ? palette.stone : palette.shallow;
          const weight = land ? clamp((relief - coast - .015) * 4.4 + grain * .16, 0, 1) : clamp((relief - coast + .135) * 5.8, 0, .76);
          paintPixel(texture, offset, low, high, weight, palette.snow, frost);
          break;
        }
        case 'desert': {
          const palette = palettes.desert[surfaceVariant];
          const dunes = Math.sin(y * 37 + relief * 27 + x * 4) * .055;
          paintPixel(texture, offset, palette.dark, palette.light, clamp(relief * 1.2 + dunes + grain * .11, 0, 1), palette.dust, clamp((clouds - .54) * 1.5, 0, 1));
          break;
        }
        case 'gas': {
          const palette = palettes.gas[surfaceVariant];
          const drift = clouds * (.21 + surfaceVariant * .07) + relief * .11;
          const bandPhase = (latitude + drift) * bandScale;
          const band = Math.sin(bandPhase * 22) * .22 + Math.sin(bandPhase * 61) * .105 + Math.sin(bandPhase * 144) * .069;
          paintPixel(texture, offset, palette.dark, palette.light, clamp(.53 + band + (relief - .5) * .75, 0, 1), palette.cloud, clamp((clouds - .47) * 1.1, 0, .55));
          break;
        }
        case 'rock': {
          const palette = palettes.rock[surfaceVariant];
          const veins = Math.max(0, 1 - Math.abs(relief - .425) * 37);
          const deposits = clamp((clouds - .43) * 2.4, 0, 1);
          paintPixel(texture, offset, palette.dark, palette.light, clamp(relief * .9 + grain * .22, 0, 1),
            palette.mineral, veins * deposits);
          break;
        }
        case 'ice': {
          const palette = palettes.ice[surfaceVariant];
          const fracture = Math.max(0, 1 - Math.abs(relief - .43) * 75) * .65;
          paintPixel(texture, offset, palette.dark, palette.light, clamp(relief * .95 + clouds * .75 + grain * .14, 0, 1), palette.fissure, fracture);
          break;
        }
      }
    }
  }
  return texture;
}
