import { clamp } from './planets';
import type { PlanetAppearance } from './space-scene';

import { fractalNoise, hash, mix, noise, TAU } from './spherical-noise';

export const textureWidth = 2048;
export const textureHeight = 1024;
export const terrainRelief = {
  heightScale: .055,
  shadowSteps: 12,
  shadowStart: .003,
  shadowStepScale: .00165,
  shadowBias: .00045,
} as const;
const surfaceScales = [4.1, 2.8, 5.4, 6.7] as const;
const seaLevels = [.52, .43, .52, .49] as const;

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

function impactCraters(seed: number) {
  return Array.from({ length: 42 }, (_, index) => {
    const y = hash(index, 0, 0, seed) * 2 - 1;
    const longitude = hash(index, 1, 0, seed) * TAU;
    const horizontal = Math.sqrt(1 - y * y);
    const radius = .035 + hash(index, 2, 0, seed) ** 3 * .23;
    return { x: horizontal * Math.cos(longitude), y, z: horizontal * Math.sin(longitude), radius };
  });
}

function gasStorms(seed: number) {
  return Array.from({ length: 6 }, (_, index) => ({
    longitude: hash(index, 4, 0, seed) * TAU,
    latitude: (hash(index, 5, 0, seed) - .5) * 2.1,
    width: .14 + hash(index, 6, 0, seed) * .23,
    height: .045 + hash(index, 7, 0, seed) * .085,
    spin: hash(index, 8, 0, seed) < .5 ? -1 : 1,
  }));
}

function paintPixel(buffer: Uint8Array, offset: number, low: number[], high: number[], weight: number, overlay = high, opacity = 0) {
  for (let channel = 0; channel < 3; channel++) {
    buffer[offset + channel] = Math.round(mix(mix(low[channel], high[channel], weight), overlay[channel], opacity));
  }
}

function smoothstep(min: number, max: number, value: number) {
  const t = clamp((value - min) / (max - min), 0, 1);
  return t * t * (3 - 2 * t);
}

export function oceanElevation(x: number, y: number, z: number, seed: number, variant: NonNullable<PlanetAppearance['surfaceVariant']>) {
  const wx = x + .42 * (noise(x * 3.1, y * 3.1, z * 3.1, seed + 71) - .5);
  const wy = y + .42 * (noise(x * 3.1 + 7, y * 3.1, z * 3.1, seed + 109) - .5);
  const wz = z + .42 * (noise(x * 3.1, y * 3.1, z * 3.1 - 7, seed + 151) - .5);
  // Sample on the sphere so the coastline wraps continuously across the map seam.
  const continent = fractalNoise(wx, wy, wz, seed, surfaceScales[variant] * .72);
  const coastDetail = noise(wx * 28, wy * 28, wz * 28, seed + 193) - .5;
  return continent + .045 * coastDetail - seaLevels[variant];
}

function paintOcean(texture: Uint8Array, offset: number, x: number, y: number, z: number, elevation: number,
  seed: number, palette: typeof palettes.ocean[number], grain: number) {
  const latitude = Math.abs(y);
  const climate = fractalNoise(x, y, z, seed + 227, 5.6);
  const coast = smoothstep(-.004, .004, elevation);
  const shelf = smoothstep(-.045, 0, elevation);
  const shallow = .17 * smoothstep(-.19, -.02, elevation) + shelf * (.16 + .33 * climate);
  const cold = latitude + .33 * (climate - .5);
  const seaIce = smoothstep(.94, 1.02, cold);

  // Restrict ridges to elevated regions and vary vegetation independently of height.
  const fold = 1 - Math.abs(2 * noise(x * 19, y * 19, z * 19, seed + 263) - 1);
  const mountains = smoothstep(.035, .20, elevation) * fold ** 3;
  const dryness = 1 - smoothstep(.29, .61, climate - .11 * Math.sin(latitude * Math.PI));
  const rock = clamp(.07 + .58 * dryness + .60 * mountains + .12 * grain, 0, 1);
  const polarSnow = smoothstep(.82, 1.00, cold);
  const mountainSnow = smoothstep(.12, .25, elevation) * smoothstep(.67, .95, cold + .17 * fold);
  const snow = mix(polarSnow, 1, mountainSnow);
  const height = .21 * smoothstep(0, .24, elevation) + .24 * mountains;
  texture[offset + 3] = Math.round(height * 255);

  for (let channel = 0; channel < 3; channel++) {
    const water = mix(palette.deep[channel], palette.shallow[channel], shallow);
    const land = mix(palette.grass[channel], palette.stone[channel], rock) * (1.04 - .19 * mountains + .09 * grain);
    texture[offset + channel] = Math.round(mix(
      mix(water, palette.snow[channel], seaIce),
      mix(land, palette.snow[channel], snow),
      coast,
    ));
  }
}

export function createTexture(planet: PlanetAppearance, width = textureWidth, height = textureHeight) {
  // Solid surfaces store linear relief height in the fourth channel.
  const texture = new Uint8Array(width * height * 4);
  const longitudes = Array.from({ length: width }, (_, column) => {
    const angle = column * TAU / width;
    return { angle, cos: Math.cos(angle), sin: Math.sin(angle) };
  });
  const { seed, surfaceVariant = 0 } = planet;
  const terrainScale = surfaceScales[surfaceVariant];
  const craters = planet.terrain === 'rock' ? impactCraters(seed) : [];
  const storms = planet.terrain === 'gas' ? gasStorms(seed) : [];
  const ocean = planet.terrain === 'ocean';
  const bandScale = [1, .54, .77, 1.32][surfaceVariant];
  const detailWeight = clamp((width - 192) / 384, 0, 1);
  const fineWeight = clamp((width - 768) / 768, 0, 1);

  for (let row = 0; row < height; row++) {
    const latitude = (row / (height - 1) - .5) * Math.PI;
    const y = Math.sin(latitude);
    const radius = Math.cos(latitude);
    const rowCraters = craters.filter(crater => Math.abs(y - crater.y) < crater.radius);
    const rowStorms = storms.filter(storm => Math.abs(latitude - storm.latitude) < storm.height);
    for (let column = 0; column < width; column++) {
      const longitude = longitudes[column];
      const x = radius * longitude.cos;
      const z = radius * longitude.sin;
      const offset = (row * width + column) * 4;
      const relief = ocean
        ? oceanElevation(x, y, z, seed, surfaceVariant)
        : fractalNoise(x, y, z, seed, terrainScale);
      const grain = (detailWeight > 0 ? detailWeight * (noise(x * 113, y * 113, z * 113, seed + 8) - .5) : 0)
        + (fineWeight > 0 ? fineWeight * .35 * (noise(x * 235, y * 235, z * 235, seed + 83) - .5) : 0);
      const clouds = ocean ? 0 : fractalNoise(x + .4, y * 1.65, z - .8, seed + 26, 7.5);

      switch (planet.terrain) {
        case 'ocean':
          paintOcean(texture, offset, x, y, z, relief, seed, palettes.ocean[surfaceVariant], grain);
          break;
        case 'desert': {
          const palette = palettes.desert[surfaceVariant];
          const dunePhase = y * 37 + relief * 27 + x * 4;
          const dunes = Math.sin(dunePhase) * .055 + Math.sin(dunePhase * 4 + clouds * 6) * .022 * detailWeight;
          paintPixel(texture, offset, palette.dark, palette.light, clamp(relief * 1.2 + dunes + .055 + grain * .16, 0, 1), palette.dust, clamp((clouds - .54) * 1.5, 0, 1));
          texture[offset + 3] = Math.round((relief * .42 + dunes * .28) * 255);
          break;
        }
        case 'gas': {
          const palette = palettes.gas[surfaceVariant];
          const drift = clouds * (.21 + surfaceVariant * .07) + relief * .11;
          const bandPhase = (latitude + drift) * bandScale;
          const band = Math.sin(bandPhase * 22) * .22 + Math.sin(bandPhase * 61) * .105 + Math.sin(bandPhase * 144) * .069;
          let stormDetail = 0;
          for (const storm of rowStorms) {
            const vertical = (latitude - storm.latitude) / storm.height;
            const delta = longitude.angle - storm.longitude;
            const horizontal = (delta - TAU * Math.round(delta / TAU)) / storm.width;
            const distance = Math.hypot(horizontal, vertical);
            if (distance >= 1) continue;
            const spiral = Math.sin(Math.atan2(vertical, horizontal) * 2 + storm.spin * distance * 17 + relief * 4);
            stormDetail += (1 - distance) ** 1.5 * (.17 + .29 * spiral);
          }
          const filaments = Math.sin(bandPhase * 285 + clouds * 9) * .028 * detailWeight;
          const shade = clamp(.53 + band + filaments + grain * .08 + (relief - .5) * .75 + stormDetail, 0, 1);
          paintPixel(texture, offset, palette.dark, palette.light, shade, palette.cloud, clamp((clouds - .47) * 1.1, 0, .55));
          break;
        }
        case 'rock': {
          const palette = palettes.rock[surfaceVariant];
          let impactRelief = 0;
          for (const crater of rowCraters) {
            const distanceSquared = 2 - 2 * (x * crater.x + y * crater.y + z * crater.z);
            if (distanceSquared >= crater.radius ** 2) continue;
            const distance = Math.sqrt(Math.max(0, distanceSquared)) / crater.radius;
            const basin = 1 - clamp(distance / .76, 0, 1) ** 2;
            const rim = Math.max(0, 1 - Math.abs(distance - .8) * 5);
            impactRelief += crater.radius * (.75 * rim ** 2 - 1.45 * basin);
          }
          const ridges = (1 - Math.abs(clouds * 2 - 1)) ** 5;
          const elevation = clamp(.218 + relief * .43 + ridges * .29 + impactRelief + grain * .026, 0, 1);
          const veins = Math.max(0, 1 - Math.abs(relief - .425) * 37);
          const deposits = clamp((clouds - .43) * 2.4, 0, 1);
          paintPixel(texture, offset, palette.dark, palette.light, clamp(elevation * 1.55 - .32 + grain * .075, 0, 1),
            palette.mineral, veins * deposits * .7);
          texture[offset + 3] = Math.round(elevation * 255);
          break;
        }
        case 'ice': {
          const palette = palettes.ice[surfaceVariant];
          const fracture = Math.max(0, 1 - Math.abs(relief - .43) * 75) * .65;
          paintPixel(texture, offset, palette.dark, palette.light, clamp(relief * .95 + clouds * .75 + .07 + grain * .19, 0, 1), palette.fissure, fracture);
          texture[offset + 3] = Math.round(clamp(relief * .38 + clouds * .16 - fracture * .034, 0, 1) * 255);
          break;
        }
      }
    }
  }
  return texture;
}
