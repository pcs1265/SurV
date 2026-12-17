// Daily mean top-of-atmosphere irradiance for a spherical, rotating planet.
// Integrate in true solar longitude. The inverse-square flux factor and
// Keplerian residence time cancel in the normalized annual latitude profile.
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

export function meanOrbitalFlux(luminositySolar: number, axisAu: number, eccentricity = 0) {
  if (!(axisAu > 0) || !(eccentricity >= 0 && eccentricity < 1) || !(luminositySolar >= 0))
    throw new RangeError('Invalid bound orbit or luminosity');
  return luminositySolar / (axisAu ** 2 * Math.sqrt(1 - eccentricity ** 2));
}

export function dailyMeanInsolation(latitudeSin: number, declinationSin: number) {
  const a = latitudeSin * declinationSin;
  const b = Math.sqrt(Math.max(0, (1 - latitudeSin ** 2) * (1 - declinationSin ** 2)));
  if (b < 1e-12) return Math.max(0, a);
  const sunset = Math.acos(clamp(-a / b, -1, 1));
  return Math.max(0, (a * sunset + b * Math.sin(sunset)) / Math.PI);
}

// Tabulate in sin(latitude), which has equal area intervals. The values are
// normalized to unit spherical mean, and north/south are symmetric annually.
export function annualMeanInsolation(tiltDegrees: number, samples = 33) {
  if (!Number.isFinite(tiltDegrees) || !Number.isInteger(samples) || samples < 2)
    throw new RangeError('Invalid insolation sampling');
  const obliquity = Math.sin(tiltDegrees * Math.PI / 180);
  const seasons = 72;
  const declinations = Array.from({ length: seasons }, (_, i) => obliquity * Math.sin((i + .5) * 2 * Math.PI / seasons));
  const values = Array.from({ length: samples }, (_, i) => {
    const y = i / (samples - 1);
    return declinations.reduce((sum, delta) => sum + dailyMeanInsolation(y, delta), 0) / seasons;
  });
  const mean = values.reduce((sum, value, i) => sum + value * (i === 0 || i === samples - 1 ? .5 : 1), 0) / (samples - 1);
  return values.map(value => value / mean);
}

export function latitudeInsolation(profile: readonly number[], latitudeSin: number) {
  const index = clamp(Math.abs(latitudeSin), 0, 1) * (profile.length - 1);
  const lower = Math.floor(index), upper = Math.min(profile.length - 1, lower + 1);
  return profile[lower] + (profile[upper] - profile[lower]) * (index - lower);
}
