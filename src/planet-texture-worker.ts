import type { PlanetAppearance } from './space-scene';
import { createTexture, textureHeight, textureWidth } from './terrain';

export interface PlanetTextureRequest {
  key: string;
  appearance: PlanetAppearance;
}

export interface PlanetTextureResult {
  key: string;
  width: number;
  height: number;
  surface: Uint8Array<ArrayBuffer>;
}

self.addEventListener('message', ({ data }: MessageEvent<PlanetTextureRequest>) => {
  const { key, appearance } = data;
  const surface = createTexture(appearance);
  const result: PlanetTextureResult = { key, width: textureWidth, height: textureHeight, surface };
  self.postMessage(result, { transfer: [surface.buffer] });
});
