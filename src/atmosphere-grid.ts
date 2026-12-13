// The polar disk spans 2π in azimuth and π/2 in elevation. Equal angular
// spacing keeps the largest radial and tangential steps comparable.
export function atmosphereGrid(screenRadius: number, quality: number) {
  const fidelity = Math.max(0, Math.min(1, (quality - .55) / .45));
  const maximum = 8 * Math.round((288 + 480 * fidelity) / 8);
  const samples = Math.PI * screenRadius * (.5 + fidelity);
  const angular = Math.max(8, Math.min(maximum, 8 * Math.ceil(samples / 8)));
  const disk = Math.max(4, angular / 4);
  const limb = Math.max(4, Math.min(Math.round(24 + 12 * fidelity), angular / 8));
  return { angular, disk, limb };
}
