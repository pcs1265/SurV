// Camera-independent factors of the shared galactic density model.
// Retain analytic thin-disk integration and ray-dependent reconstruction.
export const radialLutSize = 4096;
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
