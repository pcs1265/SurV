import { atmosphereFrame, createAtmosphereSimulation } from './atmosphere-simulation';
import type { AtmosphereAtlas, AtmosphereRequest, AtmosphereResult } from './atmosphere-worker';
import type { AtmosphereLayer, PlanetAppearance } from './space-scene';

export function createAtmosphereUpdates(invalidate: () => void) {
  let worker: Worker | undefined;
  let unavailable = false;
  let nextId = 0;
  const pending = new Map<number, (atlas?: AtmosphereAtlas) => void>();

  function disableWorker() {
    worker?.terminate();
    worker = undefined;
    unavailable = true;
    pending.clear();
    invalidate();
  }

  function post(request: AtmosphereRequest) {
    try {
      if (!worker) {
        worker = new Worker(new URL('./atmosphere-worker.ts', import.meta.url), { type: 'module' });
        worker.addEventListener('message', ({ data }: MessageEvent<AtmosphereResult>) => {
          const receive = pending.get(data.id);
          pending.delete(data.id);
          if (receive) {
            receive(data.atlas);
            if (data.atlas) invalidate();
          }
        });
        worker.addEventListener('error', disableWorker);
        worker.addEventListener('messageerror', disableWorker);
      }
      worker.postMessage(request);
    } catch {
      disableWorker();
    }
  }

  return {
    create(input: { layers: readonly AtmosphereLayer[]; appearance: PlanetAppearance }, receive: (atlas: AtmosphereAtlas) => void) {
      const id = ++nextId;
      const hasClouds = input.layers.some(layer => layer.kind === 'cloud');
      const hasAurora = input.layers.some(layer => layer.kind === 'aurora');
      let initialized = false;
      let previousCloud = NaN, previousAurora = NaN;
      let fallback: ReturnType<typeof createAtmosphereSimulation> | undefined;
      return {
        advance(hours: number, auroraActive = true) {
          if (unavailable) {
            fallback ??= createAtmosphereSimulation(input.layers, input.appearance);
            if (fallback.advance(hours, auroraActive)) receive(fallback);
            return;
          }
          if (pending.has(id)) return;
          const cloud = hasClouds ? atmosphereFrame(hours, 'cloud') : 0;
          const aurora = hasAurora && auroraActive ? atmosphereFrame(hours, 'aurora') : -Infinity;
          if (cloud === previousCloud && aurora === previousAurora) return;
          previousCloud = cloud;
          previousAurora = aurora;
          pending.set(id, atlas => { if (atlas) receive(atlas); });
          post({ id, hours, auroraActive, input: initialized ? undefined : input });
          initialized = true;
        },
        dispose() {
          pending.delete(id);
          if (worker && initialized) post({ id, release: true });
        },
      };
    },
    dispose() {
      pending.clear();
      worker?.terminate();
    },
  };
}
