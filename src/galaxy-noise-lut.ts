// Store the integer lattice of the broad molecular cloud octave.
// The smoothstep coordinate warp is still evaluated in the shader, so
// hardware trilinear interpolation reconstructs the same value noise.
// Other octaves retain their analytic evaluation for unusual ray widths.
export const broadNoiseMin = [-31, -27, -31] as const;
export const broadNoiseSize = [63, 55, 63] as const;

export function cloudLatticeValue(key: number) {
  // Match highp float arithmetic in the GLSL hash, rather than hashing
  // in JavaScript double precision (which changes the fract phase).
  const f = Math.fround;
  const product = f(key * f(.1031));
  let seed = f(product - Math.floor(product));
  seed = f(seed * f(seed + f(33.33)));
  const value = f(seed * f(seed + seed));
  return f(value - Math.floor(value));
}

export function broadNoiseLattice() {
  const [w, h, d] = broadNoiseSize;
  const [minX, minY, minZ] = broadNoiseMin;
  const result = new Float32Array(w * h * d);
  for (let z = 0; z < d; z++) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const key = x + minX + 73 * (y + minY) + 137 * (z + minZ);
    result[x + w * (y + h * z)] = cloudLatticeValue(key);
  }
  return result;
}
