// Consume the JSON written by measure-frame.mjs. The timer query usually
// resolves several frames after submission and may be reported repeatedly.
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

function percentiles(values) {
  if (!values.length) return null;
  values.sort((a, b) => a - b);
  return [.5, .95, .99].map(p => +values[Math.ceil(values.length * p) - 1].toFixed(2));
}

for (const path of process.argv.slice(2)) {
  const frames = JSON.parse(await readFile(path, 'utf8'));
  assert.ok(frames.length && frames.length % 80 === 0);
  const gpu = new Map();
  for (const frame of frames) {
    const timing = frame.gpu.timing;
    if (timing) gpu.set(timing.frameTime, timing.total);
  }
  for (const stationary of [false, true]) {
    const samples = frames.filter((_, i) => (i % 80 >= 64) === stationary);
    const timings = samples.flatMap(f => gpu.has(f.frameTime) ? [gpu.get(f.frameTime)] : []);
    const distinct = key => [...new Set(samples.map(f => f[key]))];
    console.log(JSON.stringify({
      path, stationary, count: samples.length, gpuCount: timings.length,
      cpuMs: percentiles(samples.map(f => f.cpuScene + f.cpuPost)),
      gpuMs: percentiles(timings), intervalMs: percentiles(samples.map(f => f.interval)),
      sceneDraws: distinct('sceneDrawCalls'), postDraws: distinct('postDrawCalls'),
      textures: distinct('textures'), geometries: distinct('geometries'),
      bloomBytes: distinct('bloomTargetBytes'), reused: samples.filter(f => f.reusedCapture).length,
    }));
  }
}
