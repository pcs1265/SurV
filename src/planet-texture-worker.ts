import type { PlanetAppearance } from './space-scene';
import { createGlobeTexture } from './terrain';

export interface PlanetTextureRequest {
  key: string;
  appearance: PlanetAppearance;
  width: number;
}

export interface PlanetTextureResult {
  key: string;
  texture: ReturnType<typeof createGlobeTexture>;
}

self.addEventListener('message', ({ data }: MessageEvent<PlanetTextureRequest>) => {
  const { key, appearance, width } = data;
  const texture = createGlobeTexture(appearance, width);
  const result: PlanetTextureResult = { key, texture };
  const transfer = texture.faces ? [...texture.faces, ...(texture.liquidFaces ?? [])].map(face => face.buffer) : [texture.surface.buffer];
  self.postMessage(result, { transfer });
});
