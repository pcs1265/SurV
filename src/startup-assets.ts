import type { PlanetAppearance } from './space-scene';
import type { createGlobeTexture } from './terrain';
import type { InitialDetail, StartupRequest, StartupResponse } from './startup-assets-worker';

export type StartupProgress = { label: string; shaderTask?: string; completed?: number; total?: number; ready?: boolean };
export const surfaceAssetKey = (appearance: PlanetAppearance) =>
  JSON.stringify([appearance.terrain, appearance.seed, appearance.surfaceVariant ?? 0, appearance.physical ?? null]);

type SurfaceAsset = ReturnType<typeof createGlobeTexture>;
const baseSurfaceCacheBudget = 8 * 1024 * 1024;

function surfaceBytes(asset: SurfaceAsset) {
  if (!asset.faces) return asset.surface!.byteLength;
  return [...asset.faces, ...(asset.liquidFaces ?? [])].reduce((sum, face) => sum + face.byteLength, 0);
}

// Keep only bounded CPU-side base maps across systems. Active assets are
// pinned because texture budget eviction needs their exact base data.
export function trimBaseSurfaces(surfaces: Map<string, SurfaceAsset>, active: ReadonlySet<string>, budget = baseSurfaceCacheBudget) {
  for (const key of active) {
    const asset = surfaces.get(key);
    if (asset) {
      surfaces.delete(key);
      surfaces.set(key, asset);
    }
  }
  let bytes = 0;
  for (const asset of surfaces.values()) bytes += surfaceBytes(asset);
  for (const [key, asset] of surfaces) {
    if (bytes <= budget) break;
    if (active.has(key)) continue;
    surfaces.delete(key);
    bytes -= surfaceBytes(asset);
  }
}

export function createStartupAssets() {
  const surfaces = new Map<string, ReturnType<typeof createGlobeTexture>>();
  const detailedSurfaces = new Map<string, ReturnType<typeof createGlobeTexture>>();
  const columns = new Map<string, Uint16Array>();
  let worker: Worker | undefined;
  let nextId = 0;
  let finish: (() => void) | undefined;
  let fail: ((error: Error) => void) | undefined;
  let progress: ((completed: number, total: number) => void) | undefined;
  const bases = new Map<string, { promise:Promise<void>; resolve:()=>void; reject:(error:Error)=>void }>();
  const pending = new Map<number, { resolve: (data: Uint16Array) => void; reject: (error: Error) => void; cleanup: () => void }>();

  function rejectAll(error: Error) {
    worker?.terminate();
    worker = undefined;
    fail?.(error);
    finish = fail = undefined;
    for (const request of pending.values()) { request.cleanup(); request.reject(error); }
    pending.clear();
    for (const request of bases.values()) request.reject(error);
    bases.clear();
  }

  return {
    surfaces, detailedSurfaces,
    trimSurfaces(active: ReadonlySet<string>) { trimBaseSurfaces(surfaces, active); },
    prepare(appearances: PlanetAppearance[], onProgress: (completed: number, total: number) => void, detail?: InitialDetail) {
      return new Promise<void>((resolve, reject) => {
        finish = resolve;
        fail = reject;
        progress = onProgress;
        worker = new Worker(new URL('./startup-assets-worker.ts', import.meta.url), { type: 'module' });
        worker.addEventListener('message', ({ data }: MessageEvent<StartupResponse>) => {
          if (data.kind === 'surface') {
            surfaces.set(data.key,data.data);
            bases.get(data.key)?.resolve();
            bases.delete(data.key);
          }
          else if (data.kind === 'detail') detailedSurfaces.set(data.key, data.data);
          else if (data.kind === 'column-preloaded') columns.set(data.key, data.data);
          else if (data.kind === 'progress') progress?.(data.completed, data.total);
          else if (data.kind === 'prepared') {
            finish?.();
            finish = fail = undefined;
          } else if (data.kind === 'column') {
            const request=pending.get(data.id);
            request?.cleanup();
            request?.resolve(data.data);
            pending.delete(data.id);
          } else if (data.kind === 'error') {
            const error = new Error(data.message);
            if (data.id === undefined) rejectAll(error);
            else {
              const request=pending.get(data.id);
              request?.cleanup();
              request?.reject(error);
              pending.delete(data.id);
            }
          }
        });
        worker.addEventListener('error', event => rejectAll(new Error(event.message || 'Resource worker failed')));
        worker.addEventListener('messageerror', () => rejectAll(new Error('Resource worker message failed')));
        worker.postMessage({ kind: 'prepare', appearances, detail } satisfies StartupRequest);
      });
    },
    loadBase(appearance: PlanetAppearance) {
      const key=surfaceAssetKey(appearance);
      if (surfaces.has(key)) return Promise.resolve();
      const existing=bases.get(key);
      if (existing) return existing.promise;
      if (!worker) return Promise.reject(new Error('Resource worker is unavailable'));
      let finish!:()=>void, fail!:(error:Error)=>void;
      const promise=new Promise<void>((resolve,reject)=>{finish=resolve;fail=reject;});
      bases.set(key,{promise,resolve:finish,reject:fail});
      worker.postMessage({kind:'base',appearance} satisfies StartupRequest);
      return promise;
    },
    loadColumn(key: string,signal?:AbortSignal) {
      if(signal?.aborted)return Promise.reject(signal.reason);
      const resident = columns.get(key);
      if (resident) return Promise.resolve(resident);
      return new Promise<Uint16Array>((resolve, reject) => {
        if (!worker) { reject(new Error('Resource worker is unavailable')); return; }
        const id = ++nextId;
        const owner=worker;
        const cleanup=()=>signal?.removeEventListener('abort',cancel);
        const cancel=()=>{
          if(!pending.delete(id))return;
          cleanup();
          owner.postMessage({kind:'cancel-column',id} satisfies StartupRequest);
          reject(signal?.reason ?? new Error('Optical request cancelled'));
        };
        pending.set(id, { resolve, reject, cleanup });
        signal?.addEventListener('abort',cancel,{once:true});
        owner.postMessage({ kind: 'column', key, id } satisfies StartupRequest);
      });
    },
    dispose() {
      worker?.terminate();
      worker = undefined;
      rejectAll(new Error('Resource preparation cancelled'));
      surfaces.clear();
      detailedSurfaces.clear();
      columns.clear();
    },
  };
}
