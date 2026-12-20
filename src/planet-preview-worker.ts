import { prepareOptionalWasm } from './surface-wasm';
import { paintPlanetPreview } from './planet-preview';
import type { PlanetAppearance } from './space-scene';

export interface PreviewRequest {
  key: string;
  appearance: PlanetAppearance;
  size: number;
}

export interface PreviewResponse {
  key: string;
  image?: string;
}

self.addEventListener('message', async ({ data }: MessageEvent<PreviewRequest>) => {
  const { key, appearance, size } = data;
  const result: PreviewResponse = { key };
  try {
    if (appearance.terrain !== 'gas') await prepareOptionalWasm();
    const canvas = new OffscreenCanvas(size, size);
    if (paintPlanetPreview(appearance, canvas, size)) {
      const blob = await canvas.convertToBlob();
      const reader = new FileReader();
      result.image = await new Promise<string | undefined>(resolve => {
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : undefined);
        reader.onerror = () => resolve(undefined);
        reader.readAsDataURL(blob);
      });
    }
  } catch {
    // The caller can paint with a regular canvas if the worker cannot encode this image.
  }
  self.postMessage(result);
});
