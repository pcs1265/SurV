// A radial strip in linear space. R stores normal optical depth / 3,
// G the ice fraction, B the abundance of fine forward-scattering grains.
export const ringResolution = 4096;

const clamp = (x: number) => Math.max(0, Math.min(1, x));
function smooth(x: number) {
  const t = clamp(x);
  return t * t * (3 - 2 * t);
}

function hash(index: number, seed: number) {
  let n = Math.imul(index, 0x9e3779b1) ^ seed;
  n = Math.imul(n ^ (n >>> 16), 0x7feb352d);
  n = Math.imul(n ^ (n >>> 15), 0x846ca68b);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

export function ringProfile(seed: number, depth: number) {
  if (!Number.isFinite(seed) || !Number.isFinite(depth) || depth < 0) throw new RangeError('Invalid ring parameters');
  const data = new Uint8Array(ringResolution * 4);
  const split = .58 + .16 * hash(1, seed);
  const width = .027 + .05 * hash(2, seed);
  const frost = hash(3, seed);
  const knots = Array.from({ length: 36 }, (_, i) => ({
    center: .025 + .95 * hash(i + 10, seed),
    width: .0006 + .009 * hash(i + 60, seed) ** 3,
    strength: hash(i + 110, seed) * 1.6 - 1,
  }));
  for (let i = 0; i < ringResolution; i++) {
    const x = (i + .5) / ringResolution;
    const band = (a: number, b: number, fade: number) => smooth((x - a) / fade) * smooth((b - x) / fade);
    let variation = 0;
    for (let scale = 9; scale < ringResolution; scale *= 2) {
      const j = Math.floor(x * scale);
      const left = hash(j, seed ^ scale);
      variation += (left + (hash(j + 1, seed ^ scale) - left) * smooth(x * scale - j) - .5)
        * .66 * (9 / scale) ** .13;
    }
    let structure = 1;
    for (const knot of knots) {
      structure *= 1 + knot.strength * smooth(1 - Math.abs(x - knot.center) / knot.width);
    }
    const core = band(.22, split, .012);
    const outer = band(split + width, .925, .005);
    const dust = .23 * band(0, .25, .09) + .075 * band(.91, 1, .035);
    const gaps = (1 - band(.824, .838, .002)) * (1 - band(.888, .892, .0007));
    // Tightly spaced density waves on the inner edge of the main division.
    const wave = Math.max(0, split - x);
    const ripple = 1 + .32 * Math.cos(5600 * wave ** 1.4) * Math.exp(-wave * 15);
    const depthHere = depth * ((dust + 1.42 * core + .68 * outer) * gaps * ripple
      * structure * Math.exp(variation) + .15 * band(split + .35 * width, split + .43 * width, .001)
      + .43 * band(.956, .962, .001));
    data.set([Math.round(255 * clamp(depthHere / 3)),
      Math.round(255 * clamp(.14 + .34 * frost + .32 * core + .11 * outer + .32 * variation)),
      Math.round(255 * clamp(.12 + 2.9 * dust + .35 * outer - .13 * variation)), 255], i * 4);
  }
  return data;
}

// Filter transmitted light, not optical depth. Log spacing resolves the
// rapid change at grazing incidence. Below 1/512 even the smallest nonzero
// byte of optical depth transmits less than one byte of light.
export const stepsPerOctave = 4;
export const transmissionLayers = 9 * stepsPerOctave + 1;

export function ringTransmissions(profile: Uint8Array) {
  const data = new Uint8Array(ringResolution * transmissionLayers);
  const lookup = new Uint8Array(256);
  for (let layer = 0; layer < transmissionLayers; layer++) {
    const path = 2 ** (layer / stepsPerOctave);
    for (let i = 0; i < lookup.length; i++) {
      lookup[i] = Math.round(255 * Math.exp(-3 * i * path / 255));
    }
    for (let i = 0; i < ringResolution; i++) {
      data[layer * ringResolution + i] = lookup[profile[i * 4]];
    }
  }
  return data;
}
