import type { Orbit } from './stellar-system';

// Holman & Wiegert (1999), https://doi.org/10.1086/300695.
// Fits for nearly circular, coplanar, prograde test particles.
export function binaryStabilityLimits(orbit: Orbit, primaryMass: number, companionMass: number) {
  const mu = companionMass / (primaryMass + companionMass);
  const { semiMajorAxisAu: axis, eccentricity: e } = orbit;
  const primaryOuterAu = axis * (.464 - .380 * mu - .631 * e + .586 * mu * e
    + .150 * e ** 2 - .198 * mu * e ** 2);
  const circumbinaryInnerAu = axis * (1.60 + 5.10 * e - 2.22 * e ** 2 + 4.12 * mu
    - 4.27 * e * mu - 5.09 * mu ** 2 + 4.61 * e ** 2 * mu ** 2);
  return { primaryOuterAu, circumbinaryInnerAu };
}
