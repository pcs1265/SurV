import type { Perturber, RadialInterval } from './orbital-stability';
import type { Vec3 } from './space-scene';

export const beltEccentricityLimit = .04;
const bins = 128;
const tau = 2 * Math.PI;

const auMetres = 149597870700;
const earthMassKg = 5.9722e24;
// Explicit population convention: radii 1–200 km, differential size
// distribution dN/dR proportional to R^-3.5. These are model priors, not
// measurements or a claim that all survivors have this size distribution.
const radiusMinM = 1000, radiusMaxM = 200000;
const meanRadiusCubed = 5 * (Math.sqrt(radiusMaxM) - Math.sqrt(radiusMinM)) /
  (radiusMinM ** -2.5 - radiusMaxM ** -2.5);

export interface DiskModel {
  slope: number;
  characteristicRadius: number;
  snowLineAu: number;
  solidSurfaceDensity: number; // kg/m² at 1 AU before depletion
  survivalFraction: number;
}

// One coherent disk per orbital host. Current luminosity is only a proxy
// for the formation-era snow line. Depletion and normalization are uncertain
// procedural priors, not calibrated predictions of individual systems.
export function planetesimalDisk(hostMass: number, luminosity: number, ageGyr: number, random: () => number): DiskModel {
  return {
    slope: .5 + random(),
    characteristicRadius: 15 + 35 * random(),
    snowLineAu: 2.7 * Math.sqrt(Math.max(.001, luminosity)),
    solidSurfaceDensity: 70 * hostMass * 10 ** (random() - .5),
    survivalFraction: 10 ** (-3 + 2 * random() - 1) / (1 + Math.max(0, ageGyr)),
  };
}

export function radialDistribution(interval: RadialInterval, planets: readonly Perturber[],
  hostMassSolar: number, disk: DiskModel) {
  const { slope, characteristicRadius, snowLineAu, solidSurfaceDensity, survivalFraction } = disk;
  const step = (interval.outer - interval.inner) / bins;
  const gaps: { axis: number; width: number; depth: number }[] = [];
  // Interior giant-planet resonances analogous to the main-belt gaps.
  // No universal clearing of every commensurability; stable islands are not
  // modeled. Widths/depths are bounded illustration parameters pending N-body calibration.
  for (const planet of planets) {
    const mu = planet.massEarth / (332946 * hostMassSolar);
    if (mu < 1e-4) continue;
    for (const ratio of [2, 2.5, 3]) {
      const axis = planet.orbit.semiMajorAxisAu / ratio ** (2 / 3);
      const width = axis * Math.min(.02, .35 * Math.sqrt(mu));
      if (axis + 4 * width < interval.inner || axis - 4 * width > interval.outer) continue;
      gaps.push({ axis, width, depth: Math.min(.85, .45 + 8 * Math.sqrt(mu)) });
    }
  }
  const cdf = new Float64Array(bins + 1);
  let massKg = 0;
  for (let i = 0; i < bins; i++) {
    const a = interval.inner + (i + .5) * step;
    let weight = a ** (1 - slope) * Math.exp(-((a / characteristicRadius) ** (2 - slope)));
    for (const gap of gaps) {
      const d = (a - gap.axis) / gap.width;
      weight *= 1 - gap.depth * Math.exp(-.5 * d * d);
    }
    // Smooth ice enhancement around the approximate formation snow line.
    const ice = 1 / (1 + Math.exp(-8 * (a / snowLineAu - 1)));
    const solidMass = weight * (1 + 2 * ice) * solidSurfaceDensity * survivalFraction
      * tau * auMetres ** 2 * step;
    const meanBodyMass = 4 * Math.PI / 3 * (3000 - 1400 * ice) * meanRadiusCubed;
    massKg += solidMass;
    cdf[i + 1] = cdf[i] + solidMass / meanBodyMass;
  }
  return { cdf, step, inner: interval.inner, massEarth: massKg / earthMassKg,
    population: cdf[bins] };
}

export function sampleAxis(profile: ReturnType<typeof radialDistribution>, random: () => number) {
  const { cdf, step, inner } = profile;
  const total = cdf[bins];
  if (!(total > 0) || !Number.isFinite(total)) return inner + random() * bins * step;
  const target = random() * total;
  let lo = 0, hi = bins;
  while (hi - lo > 1) {
    const mid = (lo + hi) >>> 1;
    if (cdf[mid] <= target) lo = mid;
    else hi = mid;
  }
  const weight = cdf[hi] - cdf[lo];
  const fraction = weight > 0 ? (target - cdf[lo]) / weight : .5;
  return inner + (lo + fraction) * step;
}

// Truncated Rayleigh via inverse CDF, no rejection loops. The apsidal
// excursions stay inside the screened annulus, including for narrow belts.
export function sampleEccentricity(a: number, interval: RadialInterval, random: () => number) {
  const cap = Math.max(0, Math.min(beltEccentricityLimit,
    .98 * (a - interval.inner) / a, .98 * (interval.outer - a) / a));
  const sigma = .022;
  return sigma * Math.sqrt(-2 * Math.log1p(random() * Math.expm1(-.5 * (cap / sigma) ** 2)));
}

export interface BeltParticle {
  basis: readonly [Vec3, Vec3]; // periapsis-oriented semimajor/minor vectors
  period: number;
  eccentricity: number;
  phase: number; // epoch mean anomaly in radians
}

// Second-order expansion of cos(E), sin(E), with E - e sin(E) = M.
// The map-only low-e approximation uses exactly the same two transcendental
// calls as the former circular path, no extra allocations, and Float64 time
// reduction on the CPU. Close-up bodies still use the exact Kepler solver.
export function writeBeltPosition(particle: BeltParticle, hours: number,
  out: Float32Array | Float64Array, offset: number) {
  const { basis: [a, b], period, eccentricity: e, phase } = particle;
  const m = tau * (hours % period) / period + phase;
  const c = Math.cos(m), s = Math.sin(m);
  const ss = s * s, ee = e * e;
  const x = c - e * (1 + ss) - 1.5 * ee * c * ss;
  const y = s + e * s * c + ee * s * (1.5 * c * c - .5);
  out[offset] = a[0] * x + b[0] * y;
  out[offset + 1] = a[1] * x + b[1] * y;
  out[offset + 2] = a[2] * x + b[2] * y;
}
