import { orderedAtmosphereLayers } from './atmosphere-layers';
import type { PreviewRequest, PreviewResponse } from './planet-preview-worker';
import type { PlanetAppearance } from './space-scene';

export const planetPreviewSize = 256;

const previews = new Map<string, string>();
const pending = new Map<string, { request: PreviewRequest; listeners: Array<(image?: string) => void> }>();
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

async function paintOnMainThread({ key, appearance, size }: PreviewRequest) {
  try {
    const { paintPlanetPreview } = await import('./planet-preview');
    const canvas = document.createElement('canvas');
    finish(key, paintPlanetPreview(appearance, canvas, size) ? canvas.toDataURL() : undefined);
  } catch {
    finish(key);
  }
}

function useMainThread() {
  worker?.terminate();
  worker = undefined;
  workerUnavailable = true;
  for (const { request } of pending.values()) void paintOnMainThread(request);
}

export function loadPlanetPreview(appearance: PlanetAppearance, size: number): Promise<string | undefined> {
  const layers = orderedAtmosphereLayers(appearance.atmosphere);
  const key = JSON.stringify([appearance.terrain, appearance.seed, appearance.surfaceVariant, appearance.liquidOptics, appearance.physical ?? null, layers, appearance.atmosphere?.absorption, size, 15]);
  const cached = previews.get(key);
  if (cached) return Promise.resolve(cached);
  return new Promise(resolve => {
    const existing = pending.get(key);
    if (existing) {
      existing.listeners.push(resolve);
      return;
    }
    const request = { key, appearance, size };
    pending.set(key, { request, listeners: [resolve] });
    if (!worker && !workerUnavailable) {
      try {
        worker = new Worker(new URL('./planet-preview-worker.ts', import.meta.url), { type: 'module' });
        worker.addEventListener('message', ({ data }: MessageEvent<PreviewResponse>) => {
          const request = pending.get(data.key);
          if (data.image) finish(data.key, data.image);
          else if (request) void paintOnMainThread(request.request);
        });
        worker.addEventListener('error', useMainThread);
        worker.addEventListener('messageerror', useMainThread);
      } catch {
        workerUnavailable = true;
      }
    }
    if (worker) worker.postMessage(request);
    else void paintOnMainThread(request);
  });
}
