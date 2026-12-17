import type { AtmosphereLayer, PlanetAppearance } from './space-scene';
import { createCloudField } from './cloud-field';

const blockSteps = 64;
const overlapSteps = 8;
const warmupSteps = 72;

type CloudField = ReturnType<typeof createCloudField>;

// Canonical overlapping replay windows. Any requested clock position has
// the same result regardless of navigation, playback rate or seek history.
// Blend the two physical trajectories before the next window begins to
// avoid a discontinuity. The time window is a bounded memory approximation.
export function createCloudTimeline(layer: Extract<AtmosphereLayer, { kind: 'cloud' }>, seed: number,
  planet: PlanetAppearance, width: number, height: number) {
  // Every block of this timeline has identical geometry and circulation.
  // Keep the immutable trajectory map while replacing the prognostic state.
  const replay = {};
  const models = new Map<number, { tick: number; field: CloudField }>();
  const scratch = new Uint8Array(width * height * 4);
  function at(block: number, whole: number) {
    const target = whole + 1;
    let state = models.get(block);
    if (!state || state.tick > target) {
      state = { tick: block * blockSteps - warmupSteps - 1, field: createCloudField(layer, seed, planet, width, height, replay) };
      models.set(block, state);
    }
    while (state.tick < target) state.field.step(++state.tick);
    return state.field;
  }
  return {
    write(data: Uint8Array, offset: number, position: number) {
      const whole = Math.floor(position), blend = position - whole, block = Math.floor(whole / blockSteps);
      const local = position - block * blockSteps;
      for (const key of models.keys()) if (key !== block && key !== block + 1) models.delete(key);
      const first = at(block, whole);
      first.write(data, offset, blend);
      if (local < blockSteps - overlapSteps) return;
      const second = at(block + 1, whole);
      second.write(scratch, 0, blend);
      const t = (local - (blockSteps - overlapSteps)) / overlapSteps, weight = t * t * (3 - 2 * t);
      for (let i = 0; i < scratch.length; i++)
        data[offset + i] = Math.round(data[offset + i] * (1 - weight) + scratch[i] * weight);
    },
  };
}
