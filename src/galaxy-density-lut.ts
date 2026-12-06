// Camera-independent factors of the shared galactic density model.
// Retain analytic thin-disk integration and ray-dependent reconstruction.
export const radialLutSize = 2048;
export const radialLutRadius = 70000;
export const barLutWidth = 1024;
export const barLutHeight = 256;
export const barLutExtent = [24000, 3500] as const;

function smooth(a: number, b: number, x: number) {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

export function radialFactors(radius: number) {
  return [
    Math.exp(-radius / 23800),
    Math.exp(-radius / 36000),
    7 * Math.exp(-radius / 28500),
    1 / (1 + .60 * smooth(30000, 65000, radius)),
  ] as const;
}

export function barLaneDensity(x: number, y: number) {
  const offset = (y - 900 * Math.tanh(x / 2300)) / 440;
  return Math.exp(-offset * offset - (x / 9300) ** 4);
}

export function radialDensityLut() {
  const values = new Float32Array(radialLutSize * 4);
  for (let i = 0; i < radialLutSize; i++) {
    values.set(radialFactors(radialLutRadius * i / (radialLutSize - 1)), i * 4);
  }
  return values;
}

export function barLaneLut() {
  const values = new Float32Array(barLutWidth * barLutHeight);
  for (let j = 0; j < barLutHeight; j++) {
    const y = (2 * j / (barLutHeight - 1) - 1) * barLutExtent[1];
    for (let i = 0; i < barLutWidth; i++) {
      const x = (2 * i / (barLutWidth - 1) - 1) * barLutExtent[0];
      values[i + j * barLutWidth] = barLaneDensity(x, y);
    }
  }
  return values;
}

// The combined central bar and nucleus are static and symmetric in the
// bar's principal coordinates. Store just the positive octant. A quadratic
// axis concentrates samples in the bright centre, while logarithmic storage
// preserves the very faint outer tail without half-float underflow.
export const bulgeLutSize = [128, 128, 64] as const;
export const bulgeLutExtent = [70010, 70010, 14510] as const;
const barRotationLength = Math.hypot(.22, .9755);

export function bulgeDensity(x: number, z: number, height: number) {
  const boxy = ((x / 11800) ** 4 + (z / 2700) ** 4 + (height / 1600) ** 4) ** .25;
  const nucleus = Math.hypot(x / (1900 * barRotationLength), z / (1900 * barRotationLength), height / 1150);
  return 7.2 * Math.exp(-1.7 * boxy) + 15 * Math.exp(-1.35 * nucleus);
}

export function bulgeDensityLut() {
  const [w, h, d] = bulgeLutSize;
  const values = new Float32Array(w * h * d);
  const axis = (size: number, extent: number) => Array.from({ length: size },
    (_, i) => extent * (i / (size - 1)) ** 2);
  const xs = axis(w, bulgeLutExtent[0]), zs = axis(h, bulgeLutExtent[1]), ys = axis(d, bulgeLutExtent[2]);
  for (let k = 0; k < d; k++) for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    values[i + w * (j + h * k)] = Math.log2(bulgeDensity(xs[i], zs[j], ys[k]));
  }
  return values;
}
