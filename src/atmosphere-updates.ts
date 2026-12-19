import { hasDeepAtmosphere } from './air-column';
import { atmosphereFrame, auroraCurtainCount, createAtmosphereSimulation, weatherWidth } from './atmosphere-simulation';
import type { AtmosphereAtlas, AtmosphereRequest, AtmosphereResult } from './atmosphere-worker';
import type { AtmosphereLayer, PlanetAppearance } from './space-scene';

export function createAtmosphereUpdates(invalidate: () => void, maxTextureSize: number) {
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
      const hasClouds = hasDeepAtmosphere(input.appearance) || input.layers.some(layer => layer.kind === 'cloud');
      const clouds = input.layers.filter(layer => layer.kind === 'cloud').length;
      const curtains = input.layers.length-clouds;
      const hasAurora = curtains>0;
      // Reserve the final block for parcel displacement and a block for
      // dry scattering particles when no condensate can carry their data.
      const rows = Math.max(1,clouds) + Number(!!input.appearance.physical);
      const maxWidth = Math.min(maxTextureSize,2*(maxTextureSize-2*auroraCurtainCount*curtains)/rows);
      let initialized = false, resolution = weatherWidth(0);
      let previousCloud = NaN, previousAurora = NaN;
      let fallback: ReturnType<typeof createAtmosphereSimulation> | undefined;
      return {
        advance(hours: number, auroraActive = true, screenRadius = 0) {
          if (pending.has(id)) return;
          const desired = weatherWidth(hasClouds ? screenRadius : 0,resolution);
          const next = desired<=maxWidth ? desired : weatherWidth(0);
          if (resolution !== next) {
            resolution = next;
            initialized = false;
            previousCloud = NaN;
            fallback = undefined;
          }
          if (unavailable) {
            fallback ??= createAtmosphereSimulation(input.layers, input.appearance,resolution);
            if (fallback.advance(hours, auroraActive)) receive(fallback.snapshot());
            return;
          }
          const cloud = hasClouds ? atmosphereFrame(hours, 'cloud') : 0;
          const aurora = hasAurora && auroraActive ? atmosphereFrame(hours, 'aurora') : -Infinity;
          if (cloud === previousCloud && aurora === previousAurora) return;
          previousCloud = cloud;
          previousAurora = aurora;
          pending.set(id, atlas => { if (atlas) receive(atlas); });
          post({ id, hours, auroraActive, input: initialized ? undefined : { ...input,resolution } });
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
