export const TAU = 2 * Math.PI;
export const mix = (a: number, b: number, weight: number) => a + (b - a) * weight;
const smooth = (value: number) => value * value * (3 - 2 * value);

export function hash(x: number, y: number, z: number, seed: number) {
  let bits = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 1274126177) ^ seed;
  bits = Math.imul(bits ^ (bits >>> 13), 1274126177);
  return ((bits ^ (bits >>> 16)) >>> 0) / 4294967295;
}

export function noise(x: number, y: number, z: number, seed: number) {
  const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z);
  const u = smooth(x - i), v = smooth(y - j), w = smooth(z - k);
  const a = mix(hash(i, j, k, seed), hash(i + 1, j, k, seed), u);
  const b = mix(hash(i, j + 1, k, seed), hash(i + 1, j + 1, k, seed), u);
  const c = mix(hash(i, j, k + 1, seed), hash(i + 1, j, k + 1, seed), u);
  const d = mix(hash(i, j + 1, k + 1, seed), hash(i + 1, j + 1, k + 1, seed), u);
  return mix(mix(a, b, v), mix(c, d, v), w);
}

export function fractalNoise(x: number, y: number, z: number, seed: number, scale: number) {
  let value = 0;
  let amplitude = .54;
  for (let octave = 0; octave < 5; octave++) {
    value += amplitude * noise(x * scale, y * scale, z * scale, seed + octave * 17);
    scale *= 2.12;
    amplitude *= .48;
  }
  return value;
}
