// Two Cartesian half-disks sit side by side below the polar limb strip.
// The last fraction of the projected radius uses quadratic spacing to
// resolve grazing chords. Each half includes the shared central diameter.
export const tangentFraction = .12;
export function atmosphereGrid(screenRadius: number, quality: number, angularLimit=1536) {
  const fidelity = Math.max(0, Math.min(1, (quality - .55) / .45));
  const maximum = 8 * Math.round((512 + 1024 * fidelity) / 8);
  const samples = Math.PI * screenRadius * (1 + 1.2 * fidelity);
  const angular = Math.max(16, Math.min(maximum, Math.max(16,8*Math.floor(angularLimit/8)), 8 * Math.ceil(samples / 8)));
  const disk = Math.ceil((1+tangentFraction)*angular/(2*Math.PI))+1;
  const limb = Math.max(4, Math.min(Math.round(32 + 24 * fidelity), angular / 8));
  return { angular, disk, limb };
}

// Retain storage between nearby projected sizes. The logical grid is still
// calculated for every pose; only its backing allocation is quantized.
// Shrink with a separate threshold so crossing a tier cannot oscillate.
export function atmosphereAtlasCapacity(current: number, required: number, maximum: number) {
  if (current >= required && current < required * 4) return current;
  return Math.max(required, Math.min(maximum, 2 ** Math.ceil(Math.log2(required))));
}
