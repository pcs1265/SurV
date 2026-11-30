import { clamp } from './planets.mjs';
import { atmosphereRadius, sunDot, traceAtmosphere } from './atmosphere.mjs';

const TAU = 2 * Math.PI;
const textureWidth = 768;
const textureHeight = 384;
const mix = (a, b, weight) => a + (b - a) * weight;
const smooth = (value) => value * value * (3 - 2 * value);

function hash(x, y, z, seed) {
  let bits = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 1274126177) ^ seed;
  bits = Math.imul(bits ^ (bits >>> 13), 1274126177);
  return ((bits ^ (bits >>> 16)) >>> 0) / 4294967295;
}

function noise(x, y, z, seed) {
  const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z);
  const u = smooth(x - i), v = smooth(y - j), w = smooth(z - k);
  const a = mix(hash(i, j, k, seed), hash(i + 1, j, k, seed), u);
  const b = mix(hash(i, j + 1, k, seed), hash(i + 1, j + 1, k, seed), u);
  const c = mix(hash(i, j, k + 1, seed), hash(i + 1, j, k + 1, seed), u);
  const d = mix(hash(i, j + 1, k + 1, seed), hash(i + 1, j + 1, k + 1, seed), u);
  return mix(mix(a, b, v), mix(c, d, v), w);
}

function terrainNoise(x, y, z, seed, scale) {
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
  ocean: { deep: [17, 53, 92], shallow: [29, 123, 139], grass: [48, 113, 73], stone: [174, 153, 98], snow: [218, 234, 231], cloud: [229, 242, 249] },
  desert: { dark: [85, 38, 37], light: [224, 145, 92], dust: [244, 186, 127] },
  gas: { dark: [61, 40, 103], light: [213, 183, 213], cloud: [251, 215, 184] },
  ice: { dark: [42, 90, 150], light: [186, 225, 237], fissure: [22, 58, 119] },
};

function paintPixel(buffer, offset, low, high, weight, overlay = high, opacity = 0) {
  for (let channel = 0; channel < 3; channel++) {
    buffer[offset + channel] = mix(mix(low[channel], high[channel], weight), overlay[channel], opacity);
  }
}

export function createTexture(planet) {
  const texture = new Uint8ClampedArray(textureWidth * textureHeight * 3);
  const longitudes = Array.from({ length: textureWidth }, (_, column) => {
    const angle = column * TAU / textureWidth;
    return [Math.cos(angle), Math.sin(angle)];
  });
  const palette = palettes[planet.terrain];
  const { seed } = planet;

  for (let row = 0; row < textureHeight; row++) {
    const latitude = (row / (textureHeight - 1) - .5) * Math.PI;
    const y = Math.sin(latitude);
    const radius = Math.cos(latitude);
    for (let column = 0; column < textureWidth; column++) {
      const x = radius * longitudes[column][0];
      const z = radius * longitudes[column][1];
      const offset = (row * textureWidth + column) * 3;
      const relief = terrainNoise(x, y, z, seed, 4.1);
      const grain = noise(x * 113, y * 113, z * 113, seed + 8);
      const clouds = terrainNoise(x + .4, y * 1.65, z - .8, seed + 26, 7.5);

      switch (planet.terrain) {
        case 'ocean': {
          const land = relief > .455;
          const frost = clamp((Math.abs(y) + relief * .21 - .88) * 8, 0, 1);
          const haze = clamp((clouds - .52) * 3.4, 0, .83);
          const low = land ? palette.grass : palette.deep;
          const high = land ? palette.stone : palette.shallow;
          const weight = land ? clamp((relief - .47) * 4.4 + grain * .16, 0, 1) : clamp((relief - .32) * 5.8, 0, .76);
          paintPixel(texture, offset, low, high, weight, palette.snow, frost);
          for (let channel = 0; channel < 3; channel++) {
            texture[offset + channel] = mix(texture[offset + channel], palette.cloud[channel], haze);
          }
          break;
        }
        case 'desert': {
          const dunes = Math.sin(y * 37 + relief * 27 + x * 4) * .055;
          paintPixel(texture, offset, palette.dark, palette.light, clamp(relief * 1.2 + dunes + grain * .11, 0, 1), palette.dust, clamp((clouds - .54) * 1.5, 0, 1));
          break;
        }
        case 'gas': {
          const drift = clouds * .21 + relief * .11;
          const band = Math.sin((latitude + drift) * 22) * .22 + Math.sin((latitude + drift) * 61) * .105 + Math.sin((latitude + drift) * 144) * .069;
          paintPixel(texture, offset, palette.dark, palette.light, clamp(.53 + band + (relief - .5) * .75, 0, 1), palette.cloud, clamp((clouds - .47) * 1.1, 0, .55));
          break;
        }
        case 'ice': {
          const fracture = Math.max(0, 1 - Math.abs(relief - .43) * 75) * .65;
          paintPixel(texture, offset, palette.dark, palette.light, clamp(relief * .95 + clouds * .75 + grain * .14, 0, 1), palette.fissure, fracture);
          break;
        }
      }
    }
  }
  return texture;
}

export function createGlobe(surface) {
  const context = surface.getContext('2d');
  const size = surface.width;
  const frame = context.createImageData(size, size);
  const surfaceSamples = [];
  const atmosphereSamples = [];
  for (let row = 0; row < size; row++) {
    const y = ((row + .5) * 2 / size - 1) * atmosphereRadius;
    for (let column = 0; column < size; column++) {
      const x = ((column + .5) * 2 / size - 1) * atmosphereRadius;
      const radiusSquared = x * x + y * y;
      if (radiusSquared >= atmosphereRadius ** 2) continue;
      const offset = (row * size + column) * 4;
      const front = Math.sqrt(atmosphereRadius ** 2 - radiusSquared);
      const isSurface = radiusSquared < 1;
      const z = isSurface ? Math.sqrt(1 - radiusSquared) : -front;
      const scattering = traceAtmosphere(x, y, front, z);
      atmosphereSamples.push({ offset, isSurface, ...scattering });
      if (!isSurface) continue;
      const sun = Math.max(0, sunDot(x, y, z));
      const light = .075 + 1.02 * sun ** .83;
      const twilight = (1 - clamp(sun / .45, 0, 1)) ** 2 * clamp(sun / .1, 0, 1);
      surfaceSamples.push({ offset, x, y, z, light, twilight });
    }
  }

  const scatteringColors = new Float32Array(frame.data.length);
  let previousPlanet;

  function bakeAtmosphere(planet) {
    const color = [1, 3, 5].map((index) => parseInt(planet.atmosphere.slice(index, index + 2), 16));
    const { molecular, aerosol } = planet.scattering;
    const [r, g, b] = color;
    for (const { offset, isSurface, red, green, blue, haze, viewColumn } of atmosphereSamples) {
      const dust = haze * aerosol;
      const glowR = red * molecular * r + dust * mix(r, 255, .36);
      const glowG = green * molecular * g + dust * mix(g, 236, .36);
      const glowB = blue * molecular * b + dust * mix(b, 210, .36);
      if (isSurface) {
        scatteringColors[offset] = glowR;
        scatteringColors[offset + 1] = glowG;
        scatteringColors[offset + 2] = glowB;
        scatteringColors[offset + 3] = Math.exp(-(molecular * .57 + aerosol * .32) * viewColumn);
      } else {
        // The canvas expects straight alpha. Keep the faint glow transparent over the stars.
        const opacity = Math.min(.94, Math.max(glowR, glowG, glowB) / 235);
        const unpremultiply = opacity ? 1 / opacity : 0;
        frame.data[offset] = glowR * unpremultiply;
        frame.data[offset + 1] = glowG * unpremultiply;
        frame.data[offset + 2] = glowB * unpremultiply;
        frame.data[offset + 3] = opacity * 255;
      }
    }
  }

  return function render(texture, planet, longitude, latitude) {
    if (planet !== previousPlanet) {
      bakeAtmosphere(planet);
      previousPlanet = planet;
    }
    const tilt = Math.sin(latitude);
    const upright = Math.cos(latitude);
    const shift = longitude / TAU;
    for (const { offset, x, y, z, light, twilight } of surfaceSamples) {
      const rotatedY = clamp(y * upright + z * tilt, -1, 1);
      const rotatedZ = z * upright - y * tilt;
      const u = Math.atan2(x, rotatedZ) / TAU + shift;
      const column = Math.floor((u - Math.floor(u)) * textureWidth);
      const row = Math.round((Math.asin(rotatedY) / Math.PI + .5) * (textureHeight - 1));
      const source = (row * textureWidth + column) * 3;
      const transmission = light * scatteringColors[offset + 3];
      frame.data[offset] = texture[source] * transmission + scatteringColors[offset];
      frame.data[offset + 1] = texture[source + 1] * transmission * (1 - .15 * twilight) + scatteringColors[offset + 1];
      frame.data[offset + 2] = texture[source + 2] * transmission * (1 - .34 * twilight) + scatteringColors[offset + 2];
      frame.data[offset + 3] = 255;
    }
    context.putImageData(frame, 0, 0);
  };
}
