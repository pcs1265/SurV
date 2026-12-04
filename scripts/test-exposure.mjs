// Run with Node.js 22+: node --experimental-strip-types scripts/test-exposure.mjs
import assert from 'node:assert/strict';
import {
  width, height, minLogLuminance, maxLogLuminance, darkAdaptedEV,
  meterDominantLuminance, advanceExposureEV, visualTargetEV,
} from '../src/exposure-model.ts';

function sample(luminance, center = [.5, .5], previousLog, moving = false) {
  const pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const log = Math.log2(Math.max(2 ** minLogLuminance, luminance(x, y)));
    const code = Math.round(65535 * Math.max(0, Math.min(1,
      (log - minLogLuminance) / (maxLogLuminance - minLogLuminance))));
    const i = 4 * (x + y * width);
    pixels[i] = code >> 8;
    pixels[i + 1] = code & 255;
    pixels[i + 3] = 255;
  }
  return meterDominantLuminance(pixels, center, previousLog, moving);
}
const near = (a, b, tolerance = .03) => assert.ok(Math.abs(a - b) <= tolerance, `${a} != ${b}`);
const disk = (x, y, cx, cy, r) => Math.hypot(x - cx, y - cy) < r;
const planet = (x, y) => disk(x, y, 48, 27, 21);
const sky = 1e-9;
const day = Math.log2(.18 / .2);

// A faint galaxy remains at the dark-adapted sensitivity while panning,
// zooming, or changing the optical axis. Empty space cannot raise it.
for (const offset of [-60, -30, -10, 0, 10, 30, 60])
  for (const radius of [8, 15, 24])
    near(sample((x, y) => Math.hypot((x - 47.5 - offset) / 1.4, y - 26.5) < radius ? 8e-7 : sky).ev, darkAdaptedEV);
for (const center of [[.1, .5], [.5, .5], [.9, .5]])
  near(sample(() => 4e-7, center).ev, darkAdaptedEV);
near(sample(() => 0).ev, darkAdaptedEV);

// Dominant resolved objects, not isolated bright pixels, set exposure.
near(sample(() => .2).ev, day);
near(sample((x, y) => planet(x, y) ? .2 : sky).ev, day);
near(sample((x, y) => x === 75 && y === 28 ? 1e6 : planet(x, y) ? .2 : sky).ev, day);
near(sample((x, y) => disk(x, y, 91, 27, 3) ? 100 : planet(x, y) ? .2 : sky).ev, day);
near(sample((x, y) => x === 48 && y === 27 ? 1e6 : sky).ev, darkAdaptedEV);
near(sample((x, y) => disk(x, y, 48, 27, 4) ? 100 : sky).ev, Math.log2(.18 / 100));
near(sample((x, y) => planet(x, y) && !disk(x, y, 43, 27, 21) ? .2 : sky).ev, day);
near(sample((x, y) => planet(x, y) ? 1e-5 : sky).ev, Math.log2(.18 / 1e-5));
near(sample((x, y) => planet(x, y) ? (x > 48 ? .2 : 1e-5) : sky).ev, day);

// Near-tied separated peaks retain the previous credible exposure group.
// When one group ceases to dominate, switch even during camera motion.
const split = (x) => x < 48 ? .2 : .002;
near(sample(split, [.48, .5], Math.log2(.002), true).ev, Math.log2(.18 / .002));
near(sample(split, [.52, .5], Math.log2(.2), true).ev, day);
near(sample(() => .2, [.5, .5], Math.log2(.002), true).ev, day);
near(sample(() => sky, [.5, .5], Math.log2(.2), true).ev, darkAdaptedEV);

for (let x = -32; x < 24; x += .01)
  assert.ok(visualTargetEV(x + .01) <= visualTargetEV(x) + 1e-9);

function adapt(from, to, seconds, fps) {
  let value = from;
  for (let i = 0; i < Math.round(seconds * fps); i++) value = advanceExposureEV(value, to, 1 / fps);
  return value;
}
assert.ok(adapt(0, 16, 1.5, 60) >= 14.4);
assert.ok(adapt(16, 0, 1, 60) < .1);
near(adapt(0, 16, 1.5, 30), adapt(0, 16, 1.5, 60));
near(adapt(0, 16, 1.5, 120), adapt(0, 16, 1.5, 60));
console.log('Exposure model regression tests passed.');
