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

// Readiness is relative to the allocated display count, never the uncapped
// physical demand. A dense belt must not retain an opaque strip at close zoom
// simply because its true population exceeds the graphics budget.
export function fieldGuideBlend(area: number, visiblePoints: number, allocated: number, blend: number) {
  if (area < .5) return 0;
  const ready = allocated > 0 ? Math.min(1,visiblePoints/allocated) : 1;
  const coverage = Math.min(1,(area-.5)/3.5);
  return coverage * ((1-blend) + .08*blend*(1-ready));
}

// Wall-clock time, independent of simulation pause, reverse or acceleration.
// Clamp long frame gaps so resuming a hidden tab cannot reveal a batch at once.
export const guidePointFadeMs = 240;
export function guideFadeStep(previousMs: number, nowMs: number) {
  return Number.isFinite(previousMs) ? Math.max(0,Math.min(50,nowMs-previousMs))/guidePointFadeMs : 0;
}
export function approachGuideFade(value: number, target: boolean, step: number) {
  return target ? Math.min(1,value+step) : Math.max(0,value-step);
}
export function guidePointOpacity(fade: number) {
  return fade*fade*(3-2*fade);
}
