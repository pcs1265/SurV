// Shared image-space exposure model. Inspired by the publicly documented
// dominant-area, centre-weighted histogram approach, not a reproduction of
// SpaceEngine's proprietary implementation.
export const width = 96, height = 54;
export const minLogLuminance = -32, maxLogLuminance = 24;
export const darkAdaptedEV = 16;
const minEV = -24;
const bins = 256;
const binWidth = (maxLogLuminance - minLogLuminance) / (bins - 1);
const middleGrey = Math.log2(.18);
const darkLimit = middleGrey - darkAdaptedEV - .75;
const darkBin = Math.floor((darkLimit - minLogLuminance) / binWidth);
export const clampEV = (value: number) => Math.max(minEV, Math.min(darkAdaptedEV, value));
function smoothUnit(value: number) {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
}

export function visualTargetEV(logLuminance: number) {
  // Smooth transition to a fixed sensitivity in sufficiently faint scenes.
  const difference = darkAdaptedEV - (middleGrey - logLuminance);
  const knee = .75;
  const reduction = difference <= -knee ? 0 : difference >= knee ? difference
    : (difference + knee) ** 2 / (4 * knee);
  return clampEV(darkAdaptedEV - reduction);
}

export function advanceExposureEV(ev: number, desired: number, dt: number) {
  const difference = desired - ev;
  if (Math.abs(difference) <= .025) return desired;
  // Dampen minor changes in dark scenes, but never delay a large change
  // simply because the camera is moving. EV interpolation is frame-rate independent.
  const minorDarkChange = smoothUnit((Math.min(ev, desired) - 8) / 4)
    * (1 - smoothUnit((Math.abs(difference) - .5) / 2));
  const tau = difference > 0 ? .65 : .18 + .72 * minorDarkChange;
  return ev + difference * (1 - Math.exp(-Math.max(0, dt) / tau));
}

export interface ExposureReading {
  ev: number;
  logLuminance: number;
  support: number;
}

// Normalized log luminance is packed into R/G (16-bit, high byte first).
// Accumulate one centre-weighted histogram. The bounded dark vote lets a
// visible object win over empty space, without making a single hot pixel
// an exposure target. Very bright regions receive at most a 4x vote.
export function meterDominantLuminance(
  pixels: Uint8Array, center: readonly [number, number] = [.5, .5],
  previousLog?: number, moving = false,
): ExposureReading {
  const histogram = new Float64Array(bins);
  const cx = Math.max(0, Math.min(1, center[0]));
  const cy = 1 - Math.max(0, Math.min(1, center[1]));
  let total = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = 4 * (x + y * width);
    const code = 256 * pixels[i] + pixels[i + 1];
    const log = minLogLuminance + (maxLogLuminance - minLogLuminance) * code / 65535;
    const dx = ((x + .5) / width - cx) / .26;
    const dy = ((y + .5) / height - cy) / .26;
    const spatial = .15 + .85 * Math.exp(-.5 * (dx * dx + dy * dy));
    // All sub-threshold signals correspond to the same dark adaptation.
    const visible = smoothUnit((log - darkLimit) / 4);
    const weight = spatial * (.025 + .975 * visible) * (1 + 3 * smoothUnit((log + 1) / 6));
    const position = Math.max(darkBin, (log - minLogLuminance) / binWidth);
    const lower = Math.min(bins - 1, Math.floor(position));
    const fraction = position - lower;
    histogram[lower] += weight * (1 - fraction);
    histogram[Math.min(bins - 1, lower + 1)] += weight * fraction;
    total += weight;
  }

  // A Gaussian window integrates nearby brightness levels into a cluster;
  // isolated extrema are not privileged by their absolute luminance.
  const radius = 8;
  const sigma = .75 / binWidth;
  const kernel = Array.from({ length: radius + 1 }, (_, d) => Math.exp(-.5 * (d / sigma) ** 2));
  const scores = new Float64Array(bins);
  let peak = darkBin;
  for (let b = darkBin; b < bins; b++) {
    let score = 0;
    for (let k = Math.max(darkBin, b - radius); k <= Math.min(bins - 1, b + radius); k++) {
      score += histogram[k] * kernel[Math.abs(k - b)];
    }
    scores[b] = score;
    if (score > scores[peak]) peak = b;
  }

  // Hysteresis keeps the previous brightness cluster if it is still a
  // credible competitor. No exposure lock, scene category, or view switch.
  if (previousLog !== undefined && Number.isFinite(previousLog)) {
    const oldBin = Math.max(darkBin, Math.min(bins - 1, Math.round((previousLog - minLogLuminance) / binWidth)));
    let candidate = oldBin;
    for (let b = Math.max(darkBin, oldBin - 6); b <= Math.min(bins - 1, oldBin + 6); b++) {
      if (scores[b] > scores[candidate]) candidate = b;
    }
    if (scores[candidate] >= scores[peak] * (moving ? .72 : .80)) peak = candidate;
  }

  let sum = 0, mass = 0;
  for (let k = Math.max(darkBin, peak - radius); k <= Math.min(bins - 1, peak + radius); k++) {
    const weight = histogram[k] * kernel[Math.abs(k - peak)];
    sum += weight * (minLogLuminance + k * binWidth);
    mass += weight;
  }
  const logLuminance = mass > 0 ? sum / mass : darkLimit;
  return { ev: visualTargetEV(logLuminance), logLuminance, support: mass / Math.max(total, 1e-12) };
}

export function meteredEV(pixels: Uint8Array, center: readonly [number, number] = [.5, .5]) {
  return meterDominantLuminance(pixels, center).ev;
}
