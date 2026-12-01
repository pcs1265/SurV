import { createAtmosphereTexture } from './atmosphere-layers';
import type { AtmosphereLayer, PlanetAppearance } from './space-scene';
import { createTexture } from './terrain';

export interface PlanetTextureRequest {
  key: string;
  appearance: PlanetAppearance;
  layers: readonly AtmosphereLayer[];
}

export interface PlanetTextureResult {
  key: string;
  surface: Uint8Array<ArrayBuffer>;
  mask: Uint8Array<ArrayBuffer>;
}

self.addEventListener('message', ({ data }: MessageEvent<PlanetTextureRequest>) => {
  const { key, appearance, layers } = data;
  const surface = createTexture(appearance);
  const mask = createAtmosphereTexture(layers, appearance.seed);
  const result: PlanetTextureResult = { key, surface, mask };
  self.postMessage(result, { transfer: [surface.buffer, mask.buffer] });
});
