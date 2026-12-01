import { orderedAtmosphereLayers } from './atmosphere-layers';
import type { PreviewRequest, PreviewResponse } from './planet-preview-worker';
import type { PlanetAppearance } from './space-scene';

const previews = new Map<string, string>();
const pending = new Map<string, { appearance: PlanetAppearance; listeners: Array<(image?: string) => void> }>();
let worker: Worker | undefined;
let workerUnavailable = typeof OffscreenCanvas === 'undefined';

function finish(key: string, image?: string) {
  if (image) {
    if (previews.size >= 40) previews.delete(previews.keys().next().value!);
    previews.set(key, image);
  }
  for (const resolve of pending.get(key)?.listeners ?? []) resolve(image);
  pending.delete(key);
}

async function paintOnMainThread({ key, appearance }: PreviewRequest) {
  try {
    const { paintPlanetPreview } = await import('./planet-preview');
    const canvas = document.createElement('canvas');
    finish(key, paintPlanetPreview(appearance, canvas) ? canvas.toDataURL() : undefined);
  } catch {
    finish(key);
  }
}

function useMainThread() {
  worker?.terminate();
  worker = undefined;
  workerUnavailable = true;
  for (const [key, { appearance }] of pending) void paintOnMainThread({ key, appearance });
}

export function loadPlanetPreview(appearance: PlanetAppearance): Promise<string | undefined> {
  const layers = orderedAtmosphereLayers(appearance.atmosphere);
  const key = JSON.stringify([appearance.terrain, appearance.seed, appearance.surfaceVariant, layers]);
  const cached = previews.get(key);
  if (cached) return Promise.resolve(cached);
  return new Promise(resolve => {
    const request = pending.get(key);
    if (request) {
      request.listeners.push(resolve);
      return;
    }
    pending.set(key, { appearance, listeners: [resolve] });
    if (!worker && !workerUnavailable) {
      try {
        worker = new Worker(new URL('./planet-preview-worker.ts', import.meta.url), { type: 'module' });
        worker.addEventListener('message', ({ data }: MessageEvent<PreviewResponse>) => {
          const request = pending.get(data.key);
          if (data.image) finish(data.key, data.image);
          else if (request) void paintOnMainThread({ key: data.key, appearance: request.appearance });
        });
        worker.addEventListener('error', useMainThread);
        worker.addEventListener('messageerror', useMainThread);
      } catch {
        workerUnavailable = true;
      }
    }
    if (worker) worker.postMessage({ key, appearance });
    else void paintOnMainThread({ key, appearance });
  });
}
