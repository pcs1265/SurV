import type { PlanetAppearance } from './space-scene';
import type { createGlobeTexture } from './terrain';
import { loadOrCreateTerrain } from './terrain-cache';

export interface PlanetTextureRequest {
  key: string;
  appearance: PlanetAppearance;
  width: number;
}

export interface PlanetTextureResult {
  key: string;
  texture: ReturnType<typeof createGlobeTexture>;
}

self.addEventListener('message', async ({ data }: MessageEvent<PlanetTextureRequest>) => {
  const { key, appearance, width } = data;
  const texture = await loadOrCreateTerrain(appearance, width);
  const result: PlanetTextureResult = { key, texture };
  const transfer = texture.faces ? [...texture.faces, ...(texture.liquidFaces ?? [])].map(face => face.buffer) : [texture.surface.buffer];
  self.postMessage(result, { transfer });
});
