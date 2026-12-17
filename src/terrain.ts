import { clamp } from './planets';
import { physicalElevation, physicalMaterial, surfaceLiquidLimits, surfaceFrostLimits } from './physical-terrain';
import type { PlanetAppearance, Vec3 } from './space-scene';
import { encodeLiquidMaterial, liquidMaterialChannels } from './liquid-reflection';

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

function mountainRanges(seed: number, oceanVariant?: NonNullable<PlanetAppearance['surfaceVariant']>) {
  const ranges = [];
  for (let index = 0; index < 36 && ranges.length < 9; index++) {
    const sample = (channel: number) => hash(index, 12, channel, seed);
    const y = sample(0) * 2 - 1;
    const longitude = sample(1) * TAU;
    const sin = Math.sin(longitude), cos = Math.cos(longitude);
    const horizontal = Math.sqrt(1 - y * y);
    const center: Vec3 = [horizontal * cos, y, horizontal * sin];
    if (oceanVariant !== undefined && oceanElevation(...center, seed, oceanVariant) < .045) continue;

    const east: Vec3 = [-sin, 0, cos];
    const north: Vec3 = [-y * cos, horizontal, -y * sin];
    const bearing = sample(2) * TAU;
    const forward = Math.cos(bearing), sideways = Math.sin(bearing);
    const along: Vec3 = [east[0] * forward + north[0] * sideways, north[1] * sideways, east[2] * forward + north[2] * sideways];
    const across: Vec3 = [north[0] * forward - east[0] * sideways, north[1] * forward, north[2] * forward - east[2] * sideways];
    const length = .19 + sample(3) * .29;
    const width = .045 + sample(4) * .06;
    const minDot = Math.sqrt(1 - length ** 2 - (2 * width) ** 2);
    const reach = Math.sqrt(2 - 2 * minDot);
    ranges.push({
      center, along, across, length, width, reach, minDot,
      height: .60 + sample(5) * .40,
      bend: (sample(6) - .5) * width,
      summits: [-.54 + sample(7) * .22, -.07 + sample(8) * .26, .37 + sample(9) * .19],
      spurs: Array.from({ length: 3 }, (_, spur) => ({
        junction: -.62 + spur * .38 + sample(10 + spur) * .23,
        side: sample(13 + spur) < .5 ? -1 : 1,
        length: .21 + sample(16 + spur) * .27,
        height: .62 + sample(19 + spur) * .28,
      })),
    });
  }
  return ranges;
}

type MountainRange = ReturnType<typeof mountainRanges>[number];

function mountainHeight(x: number, y: number, z: number, seed: number, ranges: readonly MountainRange[]) {
  let height = 0;
  let variation: number | undefined;
  for (const range of ranges) {
    const { center, along, across, length, width } = range;
    if (x * center[0] + y * center[1] + z * center[2] < range.minDot) continue;
    const position = (x * along[0] + y * along[1] + z * along[2]) / length;
    if (Math.abs(position) >= 1) continue;
    const offset = x * across[0] + y * across[1] + z * across[2] - range.bend * position ** 2;
    if (Math.abs(offset) > 1.7 * width) continue;

    variation ??= noise(x * 22, y * 22, z * 22, seed + 263) - .5;
    const flank = offset / width + .24 * variation;
    const taper = 1 - smoothstep(.45, 1, Math.abs(position));
    let summit = .49;
    for (const peak of range.summits) {
      summit = Math.max(summit, 1 - .51 * smoothstep(0, .30, Math.abs(position - peak)));
    }
    const highGround = 1 - smoothstep(0, .86, Math.abs(flank));
    const foothills = 1 - smoothstep(0, 1.52, Math.abs(flank));
    let ridge = .73 * summit * highGround + .27 * foothills;

    // Each spur loses elevation as it runs downhill from the divide.
    for (const spur of range.spurs) {
      const progress = (position - spur.junction) / spur.length;
      if (progress <= 0 || progress >= 1) continue;
      const descent = (1 - smoothstep(.23, 1, progress)) * smoothstep(0, .17, progress);
      const distance = Math.abs(flank - spur.side * (1.5 * progress));
      const shoulder = 1 - smoothstep(0, .48, distance);
      ridge = Math.max(ridge, spur.height * descent * shoulder);
    }
    height = Math.max(height, range.height * taper * ridge * (1 + .22 * variation));
  }
  return height;
}

function hillsAndValleys(x: number, y: number, z: number, seed: number) {
  const hills = noise(x * 13, y * 13, z * 13, seed + 379);
  const gullies = noise(x * 29, y * 29, z * 29, seed + 433);
  return .76 * hills + .24 * gullies - .5;
}

function paintOcean(texture: Uint8Array, offset: number, x: number, y: number, z: number, elevation: number,
  seed: number, palette: typeof palettes.ocean[number], grain: number, rangeHeight: number, liquidMask?: Uint8Array) {
  const latitude = Math.abs(y);
  const climate = fractalNoise(x, y, z, seed + 227, 5.6);
  const coast = smoothstep(-.004, .004, elevation);
  const shelf = smoothstep(-.045, 0, elevation);
  const shallow = .17 * smoothstep(-.19, -.02, elevation) + shelf * (.16 + .33 * climate);
  const cold = latitude + .33 * (climate - .5);
  const seaIce = smoothstep(.94, 1.02, cold);
  if (liquidMask) {
    const coverage = (1 - coast) * (1 - seaIce);
    // Static wind/swell climatology, baked with the coastline in spherical
    // coordinates: large weather patches, elongated fronts and fine ripples.
    // Roughness changes the normalized reflection lobe, not the albedo.
    const winds = coverage > 0 ? noise(x * 12, y * 27, z * 12, seed + 607) : .5;
    const ripples = coverage > 0 ? noise(x * 65, y * 105, z * 65, seed + 619) : .5;
    const roughness = clamp(1 + .80 * (climate - .5) + .90 * (winds - .5)
      + .38 * (ripples - .5) + .24 * grain, .52, 1.65);
    encodeLiquidMaterial(liquidMask, offset / 4, coverage, roughness);
  }

  const inland = smoothstep(0, .11, elevation);
  const mountains = smoothstep(.01, .09, elevation) * rangeHeight;
  const hills = hillsAndValleys(x, y, z, seed);
  const dryness = 1 - smoothstep(.29, .61, climate - .11 * Math.sin(latitude * Math.PI));
  const rock = clamp(.07 + .58 * dryness + .60 * mountains + .12 * grain, 0, 1);
  const polarSnow = smoothstep(.82, 1.00, cold);
  const mountainSnow = smoothstep(.31, .82, mountains) * smoothstep(.49, .79, cold + .28 * mountains);
  const snow = mix(polarSnow, 1, mountainSnow);
  const foothills = inland * (.036 + .076 * hills);
  const height = .13 * smoothstep(0, .28, elevation) + foothills + mountains * (.21 + .065 * hills);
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

export function createTexture(planet: PlanetAppearance, width = textureWidth, height = textureHeight, liquidMask?: Uint8Array) {
  return paintTerrain(planet, width, height, undefined, width, liquidMask);
}

export function createGlobeTexture(planet: PlanetAppearance, width = textureWidth) {
  if (planet.terrain === 'gas') {
    const height = width / 2;
    return { surface: createTexture(planet, width, height), width, height };
  }
  // Match the angular resolution of the longitude map around the center of each face.
  const size = Math.round(width * 5 / 16);
  const liquidFaces = planet.terrain === 'ocean' ? Array.from({ length: 6 }, () => new Uint8Array(size * size * liquidMaterialChannels)) : undefined;
  const faces = Array.from({ length: 6 }, (_, face) => paintTerrain(planet, size, size, face, width, liquidFaces?.[face]));
  return { faces, size, liquidFaces };
}

function cubeDirection(face: number, u: number, v: number, scale: number): Vec3 {
  // WebGL face order and axes, with v increasing from the first uploaded row.
  switch (face) {
    case 0: return [scale, -v * scale, -u * scale];
    case 1: return [-scale, -v * scale, u * scale];
    case 2: return [u * scale, scale, v * scale];
    case 3: return [u * scale, -scale, -v * scale];
    case 4: return [u * scale, -v * scale, scale];
    default: return [-u * scale, -v * scale, -scale];
  }
}

function paintTerrain(planet: PlanetAppearance, width: number, height: number, face?: number, detailWidth = width, liquidMask?: Uint8Array) {
  // Solid surfaces store linear relief height in the fourth channel.
  const texture = new Uint8Array(width * height * 4);
  const longitudes = Array.from({ length: width }, (_, column) => {
    const angle = column * TAU / width;
    return { angle, cos: Math.cos(angle), sin: Math.sin(angle) };
  });
  const { seed, surfaceVariant = 0 } = planet;
  const terrainScale = surfaceScales[surfaceVariant];
  const craters = planet.terrain === 'rock' || (planet.physical && planet.terrain !== 'gas') ? impactCraters(seed) : [];
  const storms = planet.terrain === 'gas' ? gasStorms(seed) : [];
  const ocean = planet.terrain === 'ocean';
  const ranges = ocean || planet.terrain === 'rock' ? mountainRanges(seed, ocean && !planet.physical ? surfaceVariant : undefined) : [];
  const bandScale = planet.physical?.bandScale ?? [1, .54, .77, 1.32][surfaceVariant];
  const liquidLimits = planet.physical ? surfaceLiquidLimits(planet.physical) : [];
  const frostLimits = planet.physical ? surfaceFrostLimits(planet.physical) : undefined;
  const physicalGasPalette = planet.physical && planet.terrain === 'gas' ? {
    dark: planet.physical.gasColor.map(c => c * .45), light: planet.physical.gasColor.map(c => Math.min(255, c * 1.25 + 22)),
    cloud: planet.physical.gasColor.map(c => Math.min(255, .45 * c + 140)),
  } : undefined;
  const detailWeight = clamp((detailWidth - 192) / 384, 0, 1);
  const fineWeight = clamp((detailWidth - 768) / 768, 0, 1);

  for (let row = 0; row < height; row++) {
    const latitude = (row / (height - 1) - .5) * Math.PI;
    const y = Math.sin(latitude);
    const radius = Math.cos(latitude);
    const v = 2 * (row + .5) / height - 1;
    const cubeY = face === 2 ? 1 : face === 3 ? -1 : -v;
    const centerY = face === undefined ? y : cubeY / Math.sqrt(1 + v * v);
    const edgeY = face === undefined ? y : cubeY / Math.sqrt(2 + v * v);
    const minY = Math.min(centerY, edgeY), maxY = Math.max(centerY, edgeY);
    const rowRanges = ranges.filter(range => minY < range.center[1] + range.reach && maxY > range.center[1] - range.reach);
    const rowCraters = craters.filter(crater => minY < crater.y + crater.radius && maxY > crater.y - crater.radius);
    const rowStorms = storms.filter(storm => Math.abs(latitude - storm.latitude) < storm.height);
    for (let column = 0; column < width; column++) {
      const longitude = longitudes[column];
      const u = 2 * (column + .5) / width - 1;
      const [x, y, z] = face === undefined
        ? [radius * longitude.cos, centerY, radius * longitude.sin]
        : cubeDirection(face, u, v, 1 / Math.sqrt(1 + u * u + v * v));
      const offset = (row * width + column) * 4;
      const relief = planet.physical && planet.terrain !== 'gas' ? physicalElevation(planet.physical, seed, x, y, z) : ocean
        ? oceanElevation(x, y, z, seed, surfaceVariant)
        : fractalNoise(x, y, z, seed, terrainScale);
      const grain = (detailWeight > 0 ? detailWeight * (noise(x * 113, y * 113, z * 113, seed + 8) - .5) : 0)
        + (fineWeight > 0 ? fineWeight * .35 * (noise(x * 235, y * 235, z * 235, seed + 83) - .5) : 0);
      if (planet.physical && planet.terrain !== 'gas') {
        let impact = 0;
        for (const crater of rowCraters) {
          const squared = 2 - 2 * (x * crater.x + y * crater.y + z * crater.z);
          if (squared >= crater.radius ** 2) continue;
          const d = Math.sqrt(Math.max(0, squared)) / crater.radius;
          impact += crater.radius * (.37 * smoothstep(.60, .79, d) * (1 - smoothstep(.82, 1, d)) - .77 * (1 - smoothstep(.28, .78, d)));
        }
        const material = physicalMaterial(planet.physical, seed, x, y, z, relief, grain, mountainHeight(x, y, z, seed, rowRanges), impact, liquidLimits, frostLimits);
        texture.set(material.color, offset);
        texture[offset + 3] = Math.round(material.height * 255);
        if (liquidMask) encodeLiquidMaterial(liquidMask, offset / 4, material.liquid, material.roughness, material.f0);
        continue;
      }
      const clouds = ocean ? 0 : fractalNoise(x + .4, y * 1.65, z - .8, seed + 26, 7.5);

      switch (planet.terrain) {
        case 'ocean':
          paintOcean(texture, offset, x, y, z, relief, seed, palettes.ocean[surfaceVariant], grain, mountainHeight(x, y, z, seed, rowRanges), liquidMask);
          break;
        case 'desert': {
          const palette = palettes.desert[surfaceVariant];
          const dunePhase = y * 37 + relief * 27 + x * 4;
          const dunes = Math.sin(dunePhase) * .055 + Math.sin(dunePhase * 4 + clouds * 6) * .022 * detailWeight;
          paintPixel(texture, offset, palette.dark, palette.light, clamp(relief * 1.2 + dunes + .055 + grain * .16, 0, 1), palette.dust, clamp((clouds - .54) * 1.5, 0, 1));
          const duneField = smoothstep(.32, .65, clouds);
          const height = .26 * relief + (.004 + .011 * duneField) * Math.sin(dunePhase);
          texture[offset + 3] = Math.round(height * 255);
          break;
        }
        case 'gas': {
          const palette = physicalGasPalette ?? palettes.gas[surfaceVariant];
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
            const basin = 1 - smoothstep(.28, .78, distance);
            const rim = smoothstep(.60, .79, distance) * (1 - smoothstep(.82, 1, distance));
            impactRelief += crater.radius * (.37 * rim - .77 * basin);
          }
          const mountains = mountainHeight(x, y, z, seed, rowRanges);
          const hills = hillsAndValleys(x, y, z, seed);
          const elevation = clamp(.14 + relief * .30 + mountains * (.24 + .08 * hills) + .10 * hills + impactRelief, 0, 1);
          const shade = relief * .76 + mountains * .34 + impactRelief + .12 * hills + grain * .075;
          const veins = Math.max(0, 1 - Math.abs(relief - .425) * 37);
          const deposits = clamp((clouds - .43) * 2.4, 0, 1);
          paintPixel(texture, offset, palette.dark, palette.light, clamp(shade, 0, 1),
            palette.mineral, veins * deposits * .7);
          texture[offset + 3] = Math.round(elevation * 255);
          break;
        }
        case 'ice': {
          const palette = palettes.ice[surfaceVariant];
          const fracture = Math.max(0, 1 - Math.abs(relief - .43) * 75) * .65;
          paintPixel(texture, offset, palette.dark, palette.light, clamp(relief * .95 + clouds * .75 + .07 + grain * .19, 0, 1), palette.fissure, fracture);
          const trough = 1 - smoothstep(.004, .036, Math.abs(relief - .43));
          const elevation = .26 * relief + .08 * clouds + .076 * hillsAndValleys(x, y, z, seed) - .012 * trough;
          texture[offset + 3] = Math.round(clamp(elevation, 0, 1) * 255);
          break;
        }
      }
    }
  }
  return texture;
}
