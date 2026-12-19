import { fractalNoise, hash, noise, TAU } from './spherical-noise';

// A kinematic snapshot. Each plate rotates about its own Euler pole.
// Blend nearby plates by angular proximity so triple junctions and cube
// face boundaries are continuous, including where the nearest plate changes.
function platesFor(seed: number, count: number) {
  return Array.from({ length: count }, (_, i) => {
    const random = (k: number) => hash(i, k, 19, seed);
    const y = 1 - 2 * (i + .15 + .7 * random(0)) / count;
    const r = Math.sqrt(1 - y * y);
    const angle = TAU * (.381966 * i + random(1) * .12 + hash(1, 1, 1, seed));
    return { x: r * Math.cos(angle), y, z: r * Math.sin(angle),
      wx: random(2) - .5, wy: random(3) - .5, wz: random(4) - .5,
      buoyancy: random(5) - .5 };
  });
}

// The texture loop and survey sample one seed at a time.
let cached: { seed: number; plates: ReturnType<typeof platesFor> } | undefined;
export function crustAt(seed: number, x: number, y: number, z: number, count = 22) {
  if (cached?.seed !== seed || cached.plates.length !== count) {
    if (!Number.isInteger(count) || count < 2) throw new RangeError('Invalid plate count');
    cached = { seed, plates: platesFor(seed, count) };
  }
  const { plates } = cached;
  const warp = (s: number) => .105 * (noise(x*2.7,y*2.7,z*2.7,s)-.5)
    + .015 * (noise(x*10,y*10,z*10,s+13)-.5);
  const a = x + warp(seed+71), b = y + warp(seed+113), c = z + warp(seed+157);
  let nearest = -Infinity;
  for (const p of plates) nearest = Math.max(nearest, a*p.x + b*p.y + c*p.z);
  let sum = 0, buoyancy = 0, convergence = 0, projection = 0;
  let cx = 0, cy = 0, cz = 0, ux = 0, uy = 0, uz = 0;
  for (const p of plates) {
    const t = 1 - (nearest - a*p.x - b*p.y - c*p.z) * count / 2.31;
    if (t <= 0) continue;
    const w = t*t;
    const vx = p.wy*z - p.wz*y, vy = p.wz*x - p.wx*z, vz = p.wx*y - p.wy*x;
    // Pairwise closing speed projected on the line between plate centers.
    convergence += w * (vx*cx + vy*cy + vz*cz + ux*p.x + uy*p.y + uz*p.z
      - projection - sum*(vx*p.x + vy*p.y + vz*p.z));
    projection += w*(vx*p.x + vy*p.y + vz*p.z);
    cx += w*p.x; cy += w*p.y; cz += w*p.z;
    ux += w*vx; uy += w*vy; uz += w*vz;
    sum += w;
    buoyancy += w*p.buoyancy;
  }
  const continental = fractalNoise(a,b,c,seed,1.65);
  const regional = fractalNoise(a,b,c,seed+97,5);
  const coast = fractalNoise(a,b,c,seed+193,18)-.5;
  const detail = fractalNoise(x,y,z,seed+311,64)-.5;
  // Broad depressions accumulate sediment. Exposed uplands retain
  // small-scale relief, without distorting the high frequencies.
  const province = .72*continental + .28*regional + .105*buoyancy/sum;
  const high = Math.min(1, Math.max(0, (province-.36)/.24));
  const exposure = high*high*(3-2*high);
  const base = province + (.18+.82*exposure)*(.051*coast + .012*detail)
    - .042*(1-exposure);
  const compression = Math.tanh(8*convergence/(sum*sum));
  // Plate convergence sets the belt geometry. Vary its amplitude with
  // existing regional relief. Folding noise about its midpoint would
  // turn every crossing of that contour into a sharp, connected crest.
  const ridge = Math.max(0, compression) * (.49 + .24*regional + .12*coast);
  return { base, ridge, displacement: .26*ridge + .085*Math.min(0,compression) };
}
