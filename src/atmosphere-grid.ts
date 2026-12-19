// Two Cartesian half-disks sit side by side below the polar limb strip.
// The last fraction of the projected radius uses quadratic spacing to
// resolve grazing chords. Each half includes the shared central diameter.
export const tangentFraction = .12;
export function atmosphereGrid(screenRadius: number, quality: number) {
  const fidelity = Math.max(0, Math.min(1, (quality - .55) / .45));
  const maximum = 8 * Math.round((512 + 1024 * fidelity) / 8);
  const samples = Math.PI * screenRadius * (1 + 1.2 * fidelity);
  const angular = Math.max(16, Math.min(maximum, 8 * Math.ceil(samples / 8)));
  const disk = Math.ceil((1+tangentFraction)*angular/(2*Math.PI))+1;
  const limb = Math.max(4, Math.min(Math.round(32 + 24 * fidelity), angular / 8));
  return { angular, disk, limb };
}
