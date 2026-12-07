import { DataTexture, LinearFilter, RGFormat } from 'three';

const size = 256;
const limit = 4;
const minimumSpan = .12;

// Match the shader's existing erf approximation when generating the table.
// Each texel stores half the nonnegative difference erf(b) - erf(a), encoded
// in two UNORM8 channels. Linear decoding commutes with bilinear filtering.
function erf(x: number) {
  const t = 1 / (1 + .3275911 * Math.abs(x));
  const polynomial = (((((1.061405429 * t - 1.453152027) * t + 1.421413741)
    * t - .284496736) * t + .254829592) * t);
  return Math.sign(x) * (1 - polynomial * Math.exp(-x * x));
}

export function createAuroraIntegralData() {
  const values = Array.from({ length: size }, (_, i) => erf(limit * (2 * i / (size - 1) - 1)));
  const pixels = new Uint8Array(size * size * 2);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const code = Math.round(65535 * Math.max(0, values[y] - values[x]) / 2);
      const offset = 2 * (y * size + x);
      pixels[offset] = code >>> 8;
      pixels[offset + 1] = code & 255;
    }
  }
  return pixels;
}

export const auroraAssetPath = 'assets/aurora-integral-v1.bin';
export async function loadAuroraIntegralData() {
  if (!import.meta.env.PROD) return;
  try {
    const response = await fetch(import.meta.env.BASE_URL + auroraAssetPath);
    if (!response.ok) return;
    const data = new Uint8Array(await response.arrayBuffer());
    if (data.length === size * size * 2) return data;
  } catch { /* Use the identical local generator if the asset is unavailable. */ }
}

export function createAuroraIntegralTable() {
  const map = { value: null as DataTexture | null };
  const ready = { value: false };
  return {
    map, ready,
    prepare(data?: Uint8Array) {
      if (ready.value) return;
      const pixels = data?.length === size * size * 2 ? data : createAuroraIntegralData();
      const texture = new DataTexture(pixels, size, size, RGFormat);
      texture.unpackAlignment = 1;
      texture.minFilter = texture.magFilter = LinearFilter;
      texture.generateMipmaps = false;
      texture.needsUpdate = true;
      map.value = texture;
      ready.value = true;
    },
    releaseGraphics() {
      map.value?.dispose();
      map.value = null;
      ready.value = false;
    },
  };
}

// Keep the direct formula for very narrow intervals where interpolation
// across the zero-area diagonal could cause relatively large errors.
export const auroraIntegralLookup = /* glsl */ `
  uniform highp sampler2D auroraIntegralMap;
  uniform bool auroraIntegralReady;

  float auroraIntervalArea(vec2 limits) {
    if (!auroraIntegralReady || limits.y - limits.x < ${minimumSpan.toFixed(2)}) {
      return max(0.0, auroraErf(limits.y) - auroraErf(limits.x));
    }
    vec2 t = clamp(limits / ${(2 * limit).toFixed(1)} + 0.5, 0.0, 1.0);
    vec2 uv = (t * ${(size - 1).toFixed(1)} + 0.5) / ${size.toFixed(1)};
    vec2 packedArea = textureLod(auroraIntegralMap, uv, 0.0).rg;
    return dot(packedArea, vec2(65280.0, 255.0)) * (2.0 / 65535.0);
  }
`;
