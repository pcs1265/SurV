import { noise } from './spherical-noise';

// Frequencies are in inverse planet radii. Stretch the larger structures along the prevailing flow.
const bands = [
  { frequency: 72, stretch: 1.75, strength: .51 },
  { frequency: 210, stretch: 2.15, strength: .4 },
  { frequency: 530, stretch: 1.4, strength: .33 },
  { frequency: 1290, stretch: 1.2, strength: .24 },
];
const fadeStart = .3;
const fadeEnd = .85;
const visibleDensity = .14;
const clamp = (value: number) => Math.max(0, Math.min(1, value));
function smoothstep(from: number, to: number, value: number) {
  const t = clamp((value - from) / (to - from));
  return t * t * (3 - 2 * t);
}

export function cloudDetail(density: number, x: number, y: number, z: number, layer: number, footprint: number) {
  if (density <= 0) return 0;
  let detail = 0;
  for (const [index, { frequency, stretch, strength }] of bands.entries()) {
    const fade = 1 - smoothstep(fadeStart, fadeEnd, footprint * frequency * stretch);
    if (fade === 0) break;
    const sample = noise(x * frequency, y * frequency * stretch, z * frequency, layer * 31337 + index * 17);
    detail += strength * fade * (sample - .5);
  }
  return detail * smoothstep(0, visibleDensity, density);
}

// The hash, spherical axes, and bands match the CPU preview.
export const cloudDetailShader = /* glsl */ `
  float cloudDetailHash(ivec3 cell, uint seed) {
    uvec3 position = uvec3(cell);
    uint bits = (position.x * 374761393u) ^ (position.y * 668265263u) ^ (position.z * 1274126177u) ^ seed;
    bits = (bits ^ (bits >> 13u)) * 1274126177u;
    return float(bits ^ (bits >> 16u)) * (1.0 / 4294967295.0);
  }

  float cloudDetailNoise(vec3 point, uint seed) {
    ivec3 cell = ivec3(floor(point));
    vec3 t = smoothstep(vec3(0.0), vec3(1.0), fract(point));
    float a = mix(cloudDetailHash(cell, seed), cloudDetailHash(cell + ivec3(1, 0, 0), seed), t.x);
    float b = mix(cloudDetailHash(cell + ivec3(0, 1, 0), seed), cloudDetailHash(cell + ivec3(1, 1, 0), seed), t.x);
    float c = mix(cloudDetailHash(cell + ivec3(0, 0, 1), seed), cloudDetailHash(cell + ivec3(1, 0, 1), seed), t.x);
    float d = mix(cloudDetailHash(cell + ivec3(0, 1, 1), seed), cloudDetailHash(cell + ivec3(1, 1, 1), seed), t.x);
    return mix(mix(a, b, t.y), mix(c, d, t.y), t.z);
  }

  float cloudDetailBand(vec3 direction, float footprint, uint seed, float frequency, float stretch, float strength) {
    float fade = 1.0 - smoothstep(${fadeStart}, ${fadeEnd}, footprint * frequency * stretch);
    if (fade <= 0.0) return 0.0;
    return strength * fade * (cloudDetailNoise(direction * vec3(frequency, frequency * stretch, frequency), seed) - 0.5);
  }

  float cloudDetail(vec3 direction, float density, int layer, float footprint) {
    uint seed = uint(layer) * 31337u;
    return smoothstep(0.0, ${visibleDensity}, density) * (
      ${bands.map(({ frequency, stretch, strength }, index) =>
        `cloudDetailBand(direction, footprint, seed + ${index * 17}u, ${frequency.toFixed(1)}, ${stretch}, ${strength})`).join('\n      + ')});
  }
`;
