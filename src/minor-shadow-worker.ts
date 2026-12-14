import { Vector3 } from 'three';
import { createFootprints, type Triangles } from './minor-occlusion';

interface Request {
  band: number;
  first: number;
  end: number;
  axis: number[];
  chord: number;
  samples?: number[][];
  guard: number;
}

let grid: ReturnType<typeof createFootprints>;
self.onmessage = ({ data }: MessageEvent<Triangles | Request>) => {
  if ('rows' in data) {
    grid = createFootprints(data, data);
    return;
  }
  const result = data.samples
    ? grid.buildSamples(data.samples.map(ray => new Vector3().fromArray(ray)), data.guard, data.first, data.end)
    : grid.build(new Vector3().fromArray(data.axis), data.chord, data.first, data.end);
  // Transfer only the used records. Keep the grid's scratch storage for
  // the next band instead of detaching it.
  const pairs = result.pairs.slice(0, 2 * result.count);
  const ranges = result.ranges.slice(0, 2 * (data.end - data.first));
  self.postMessage({ ...data, count: result.count, pairs, ranges }, { transfer: [pairs.buffer, ranges.buffer] });
};
