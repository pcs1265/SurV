// Candidate screening, not a proof of Gyr stability. Distances are in AU.
export interface RadialInterval { inner: number; outer: number }
export interface Perturber {
  massEarth: number;
  orbit: { semiMajorAxisAu: number; eccentricity: number };
}
const earthMassesPerSolarMass = 332946;

// Wisdom (1980), as summarized by Mustill & Wyatt (2012),
// https://doi.org/10.1111/j.1365-2966.2011.19896.x.
// The Hill margin and adding the planet's radial excursion are conservative
// generation heuristics; the low-e resonance-overlap fit is not a general
// eccentric/multi-planet stability boundary.
export function exclusionZone(planet: Perturber, hostMassSolar: number): RadialInterval {
  const { semiMajorAxisAu: a, eccentricity: e } = planet.orbit;
  const mu = planet.massEarth / (hostMassSolar * earthMassesPerSolarMass);
  const hill = a * Math.cbrt(mu / 3);
  const clearance = Math.max(2 * hill, 1.3 * a * mu ** (2 / 7));
  return { inner: Math.max(0, a * (1 - e) - clearance), outer: a * (1 + e) + clearance };
}

// Only search between planets in this version. No fabricated outer reservoir
// when the available gaps are too narrow. Sorting/merging also handles nested
// or crossing planet excursions and input catalog order.
export function interplanetaryGaps(planets: readonly Perturber[], hostMassSolar: number,
  bounds: RadialInterval = { inner: 0, outer: Infinity }): RadialInterval[] {
  if (!(hostMassSolar > 0) || !(bounds.outer > bounds.inner)) return [];
  const zones = planets.map(p => exclusionZone(p, hostMassSolar))
    .sort((a, b) => a.inner - b.inner);
  const gaps: RadialInterval[] = [];
  let previous = zones[0]?.outer ?? 0;
  for (let i = 1; i < zones.length; i++) {
    const zone = zones[i];
    const inner = Math.max(previous, bounds.inner);
    const outer = Math.min(zone.inner, bounds.outer);
    // Reserve room for nonzero eccentricities and reject sliver annuli.
    if (inner > 0 && outer > inner * 1.12) gaps.push({ inner, outer });
    previous = Math.max(previous, zone.outer);
  }
  return gaps;
}
