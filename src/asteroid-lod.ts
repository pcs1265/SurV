// Rendering budgets are not astrophysical populations. They scale with the
// framebuffer area and are bounded only as a conservative unbenchmarked
// guard against huge displays and unusually dense procedural disks.
export const emergencyGuideSampleLimit = 4096;
export const guideSampleGrowthLimit = 256;
export function guideSampleBudget(pixelWidth: number, pixelHeight: number) {
  return Math.max(0, Math.min(emergencyGuideSampleLimit, Math.floor(pixelWidth * pixelHeight / 512)));
}

// A conservative face-on projected footprint, clipped to framebuffer area.
// The caller rejects entirely off-screen annuli with a bounding sphere.
export function projectedAnnulusArea(inner: number, outer: number, depth: number,
  focalPixels: number, screenPixels: number, perspective: boolean) {
  if (!(outer > inner && focalPixels > 0 && screenPixels > 0)) return 0;
  if (perspective && depth + outer <= 0) return 0;
  const scale = focalPixels / (perspective ? Math.max(depth, outer * .5) : 1);
  return Math.min(screenPixels, Math.PI * (outer - inner) * (outer + inner) * scale ** 2);
}

// Number density rather than width or mass alone drives rendering demand.
// 100,000 reference bodies/AU² and 96 pixels per representative sample are
// display calibration constants, not measured observational completeness.
export function sampleDemand(population: number, innerAu: number, outerAu: number, pixelArea: number) {
  const area = Math.PI * (outerAu - innerAu) * (outerAu + innerAu);
  return area > 0 ? Math.min(population, Math.max(0, population / area * pixelArea / (100000 * 96))) : 0;
}

// Allocate no more than the budget or rounded aggregate demand; no forced
// point per annulus. Reuse scratch buffers in the hot rendering path.
export function allocateVisibleSamples(demand: ArrayLike<number>, budget: number,
  counts: Uint32Array, remainders: Float64Array) {
  let sum = 0;
  for (let i = 0; i < demand.length; i++) sum += demand[i];
  const target = Math.min(Math.max(0, Math.floor(budget)), Math.round(sum));
  const scale = sum > 0 ? target / sum : 0;
  let left = target;
  for (let i = 0; i < demand.length; i++) {
    const share = demand[i] * scale;
    counts[i] = Math.floor(share);
    remainders[i] = share - counts[i];
    left -= counts[i];
  }
  while (left > 0) {
    let best = 0;
    for (let i = 1; i < demand.length; i++) if (remainders[i] > remainders[best]) best = i;
    counts[best]++;
    remainders[best] = -1;
    left--;
  }
}

// Projected radial width controls the continuous field / point transition.
// Smoothstep avoids a binary switch. Subpixel footprints need neither layer.
export function pointGuideBlend(inner: number, outer: number, area: number, depth: number,
  focalPixels: number, perspective: boolean) {
  if (area < .5) return 0;
  const scale = focalPixels / (perspective ? Math.max(depth,outer*.5) : 1);
  const width = (outer-inner)*scale;
  const t = Math.max(0,Math.min(1,(width-3)/15));
  return t*t*(3-2*t);
}

// Retain the field when a capped budget or progressive growth cannot yet
// supply the requested detail. No field for subpixel/off-screen annuli.
export function fieldGuideBlend(area: number, points: number, desired: number, blend: number) {
  if (area < .5) return 0;
  const ready = desired > 0 ? Math.min(1,points/desired) : 0;
  return 1-blend*ready;
}
