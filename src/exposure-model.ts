// Shared image-space exposure model. Inspired by the publicly documented
// dominant-area, centre-weighted histogram approach, not a reproduction of
// SpaceEngine's proprietary implementation.
export const width = 96, height = 54;
export const minLogLuminance = -32, maxLogLuminance = 24;
export const darkAdaptedEV = 16;
const minEV = -24;
export const bins = 256;
export const binWidth = (maxLogLuminance - minLogLuminance) / (bins - 1);
const middleGrey = Math.log2(.18);
export const darkLimit = middleGrey - darkAdaptedEV - .75;
export const darkBin = Math.floor((darkLimit - minLogLuminance) / binWidth);
// Measure a band of the upper tail in equivalent screen area. Using a
// fixed screen-area budget keeps the threshold stable even in a black sky.
const highlightSkip = .0075 * width * height;
const highlightWindow = .015 * width * height;
const highlightHeadroom = Math.log2(1.1);
// One bin of margin covers the upper fractional vote. Samples below this
// floor cannot enter the protected range even at maximum dark adaptation.
export const highlightVoteFloor = highlightHeadroom - darkAdaptedEV - binWidth;
export const highlightNeighbourRange = 1.5;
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

// Half-float HDR has enough exponent range to hold a nearby exposure
// while the display adapts. Rebase only beyond one stop; the residual
// is applied after rendering. RGBA8 needs its original per-frame gain.
export function captureExposureEV(displayEV: number, previousEV: number | undefined, halfFloat: boolean) {
  if (!halfFloat || previousEV === undefined || Math.abs(displayEV - previousEV) > 1) return displayEV;
  return previousEV;
}

function logSample(pixels: Uint8Array, offset: number) {
  const code = 256 * pixels[offset] + pixels[offset + 1];
  return Math.max(darkLimit, minLogLuminance + (maxLogLuminance - minLogLuminance) * code / 65535);
}

function addHistogramVote(histogram: Float64Array, log: number, weight: number) {
  const position = Math.max(darkBin, (log - minLogLuminance) / binWidth);
  const lower = Math.min(bins - 1, Math.floor(position));
  const fraction = position - lower;
  histogram[lower] += weight * (1 - fraction);
  histogram[Math.min(bins - 1, lower + 1)] += weight * fraction;
}

export interface ExposureReading {
  ev: number;
  logLuminance: number;
  support: number;
}

// Soft spatial support rather than binary flood-fill labels: an abrupt
// connected-component merge at a threshold would create another EV jump.
// Neighbours with similar log luminance reinforce each other continuously.
// This favours extended surfaces over isolated bright stars or noisy pixels.
export function meterDominantLuminance(
  pixels: Uint8Array, center: readonly [number, number] = [.5, .5],
  previousLog?: number, moving = false,
): ExposureReading {
  const histogram = new Float64Array(bins);
  const highlights = new Float64Array(bins);
  const logs = new Float64Array(width * height);
  const peaks = new Float64Array(logs.length);
  const peakSupport = new Float64Array(logs.length);
  const cx = Math.max(0, Math.min(1, center[0]));
  const cy = 1 - Math.max(0, Math.min(1, center[1]));
  for (let i = 0; i < logs.length; i++) {
    logs[i] = logSample(pixels, 4 * i);
    peaks[i] = logSample(pixels, 4 * i + 2);
  }
  // Each undirected edge has the same affinity in both directions.
  // Evaluate it once and reuse it in both coherence passes.
  const affinity = (a: number, b: number) => Math.exp(-.5 * ((a - b) / 1.5) ** 2);
  const edges = new Float64Array(logs.length * 4);
  const local = new Float64Array(logs.length);
  const xWeight = Array.from({ length: width }, (_, x) => {
    const d = ((x + .5) / width - cx) / .26;
    return Math.exp(-.5 * d * d);
  });
  const yWeight = Array.from({ length: height }, (_, y) => {
    const d = ((y + .5) / height - cy) / .26;
    return Math.exp(-.5 * d * d);
  });
  function connect(i: number, j: number, edge: number) {
    edges[edge] = affinity(logs[i], logs[j]);
    // A bright hit can be backed by a similarly bright or brighter neighbor.
    // Two neighbors give full weight, including along a one-cell-wide limb.
    const difference = (peaks[i] - peaks[j]) / highlightNeighbourRange;
    peakSupport[i] += smoothUnit(1 - difference);
    peakSupport[j] += smoothUnit(1 + difference);
  }
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = x + y * width, k = i * 4;
    if (x + 1 < width) connect(i, i + 1, k);
    if (y + 1 < height) {
      connect(i, i + width, k + 1);
      if (x + 1 < width) connect(i, i + width + 1, k + 2);
      if (x > 0) connect(i, i + width - 1, k + 3);
    }
  }
  // Keep the original summation order for both passes. A valid neighbour
  // contributes to the denominator even when its affinity underflows.
  function neighbours(x: number, y: number, weighted: boolean) {
    const i = x + y * width, k = i * 4;
    let sum = 0, count = 0;
    if (x > 0) { sum += edges[k - 4] * (weighted ? local[i - 1] : 1); count++; }
    if (x + 1 < width) { sum += edges[k] * (weighted ? local[i + 1] : 1); count++; }
    if (y > 0) { sum += edges[k - 4 * width + 1] * (weighted ? local[i - width] : 1); count++; }
    if (y + 1 < height) { sum += edges[k + 1] * (weighted ? local[i + width] : 1); count++; }
    if (x > 0 && y > 0) { sum += edges[k - 4 * (width + 1) + 2] * (weighted ? local[i - width - 1] : 1); count++; }
    if (x + 1 < width && y > 0) { sum += edges[k - 4 * (width - 1) + 3] * (weighted ? local[i - width + 1] : 1); count++; }
    if (x > 0 && y + 1 < height) { sum += edges[k + 3] * (weighted ? local[i + width - 1] : 1); count++; }
    if (x + 1 < width && y + 1 < height) { sum += edges[k + 2] * (weighted ? local[i + width + 1] : 1); count++; }
    return sum / Math.max(1, count);
  }
  // First-ring coherence estimates connected area; a second ring propagates
  // that support only along similar-luminance neighbours.
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    local[x + y * width] = neighbours(x, y, false);
  }
  let total = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = x + y * width;
    const log = logs[i];
    const coherence = .6 * local[i] + .4 * neighbours(x, y, true);
    const spatial = .15 + .85 * xWeight[x] * yWeight[y];
    const visible = smoothUnit((log - darkLimit) / 4);
    const weight = spatial * (.008 + .992 * visible)
      * (1 + 1.5 * smoothUnit((log + 1) / 6)) * (.003 + .997 * coherence ** 2);
    addHistogramVote(histogram, log, weight);
    if (peaks[i] > highlightVoteFloor) {
      addHistogramVote(highlights, peaks[i], spatial * smoothUnit(peakSupport[i] / 2));
    }
    total += weight;
  }

  return exposureFromHistogram(histogram, previousLog, moving, total, highlights);
}

// GPU and CPU share the same nonlinear histogram voting and history policy.
export function exposureFromHistogram(histogram: ArrayLike<number>, previousLog?: number,
  moving = false, total = Array.from(histogram).reduce((sum, value) => sum + value, 0),
  highlights?: ArrayLike<number>): ExposureReading {
  // Integrate ALL luminance clusters, not just the largest local maximum.
  // Histogram density reinforces large coherent regions without creating
  // a winner-takes-all switch when two regions have similar areas.
  const radius = 8;
  const sigma = .75 / binWidth;
  const kernel = Array.from({ length: radius + 1 }, (_, d) => Math.exp(-.5 * (d / sigma) ** 2));
  let weightedEV = 0, mass = 0, brightnessMoment = 0;
  for (let b = darkBin; b < bins; b++) {
    if (histogram[b] <= 0) continue;
    let density = 0;
    for (let k = Math.max(darkBin, b - radius); k <= Math.min(bins - 1, b + radius); k++) {
      density += histogram[k] * kernel[Math.abs(k - b)];
    }
    const log = minLogLuminance + b * binWidth;
    // Mild, continuous temporal preference; never freeze or select a peak.
    const history = previousLog === undefined || !Number.isFinite(previousLog)
      ? 1 : 1 + (moving ? .20 : .10) * Math.exp(-.5 * ((log - previousLog) / 2) ** 2);
    const vote = histogram[b] * Math.pow(density / Math.max(total, 1e-12), 1.2) * history;
    const ev = b <= darkBin + 1 ? darkAdaptedEV : visualTargetEV(log);
    mass += vote;
    weightedEV += vote * ev;
    // Soft highlight protection over coherent area, not a maximum pixel.
    brightnessMoment += vote * 2 ** (-.25 * ev);
  }
  const meanEV = mass > 0 ? weightedEV / mass : darkAdaptedEV;
  const highlightEV = mass > 0 ? -4 * Math.log2(brightnessMoment / mass) : darkAdaptedEV;
  const dominantEV = clampEV(.25 * meanEV + .75 * highlightEV);
  let area = 0, reduction = 0;
  if (highlights) for (let b = bins - 1; b >= darkBin && area < highlightSkip + highlightWindow; b--) {
    const excess = minLogLuminance + b * binWidth + dominantEV - highlightHeadroom;
    if (excess <= 0) break;
    const before = smoothUnit((area - highlightSkip) / highlightWindow);
    area += highlights[b];
    const after = smoothUnit((area - highlightSkip) / highlightWindow);
    reduction += (after - before) * excess * smoothUnit(excess);
  }
  // Limit the influence of the upper tail on dark detail. The display curve
  // compresses the remaining contrast, independently of the exposure gain.
  const darkAdaptation = smoothUnit((dominantEV - 8) / 6);
  const limit = 1.75 - 1.5 * darkAdaptation;
  const correction = limit * (1 - Math.exp(-reduction / limit));
  const ev = clampEV(dominantEV - correction);
  return { ev, logLuminance: middleGrey - dominantEV, support: mass / Math.max(total, 1e-12) };
}

export function meteredEV(pixels: Uint8Array, center: readonly [number, number] = [.5, .5]) {
  return meterDominantLuminance(pixels, center).ev;
}
