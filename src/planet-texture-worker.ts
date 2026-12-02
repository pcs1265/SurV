import type { PlanetAppearance } from './space-scene';
import { createGlobeTexture } from './terrain';

export interface PlanetTextureRequest {
  key: string;
  appearance: PlanetAppearance;
}

export interface PlanetTextureResult {
  key: string;
  texture: ReturnType<typeof createGlobeTexture>;
}

self.addEventListener('message', ({ data }: MessageEvent<PlanetTextureRequest>) => {
  const { key, appearance } = data;
  const texture = createGlobeTexture(appearance);
  const result: PlanetTextureResult = { key, texture };
  const transfer = texture.faces ? texture.faces.map(face => face.buffer) : [texture.surface.buffer];
  self.postMessage(result, { transfer });
});
