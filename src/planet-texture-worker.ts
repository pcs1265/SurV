import type { PlanetAppearance,Vec3 } from './space-scene';
import type { createGlobeTexture } from './terrain';
import { loadOrCreateTerrain } from './terrain-cache';

export interface PlanetTextureRequest {
  key: string;
  appearance: PlanetAppearance;
  width: number;
  view?:Vec3;
}

export type PlanetTextureResult = { key: string; width: number } & (
  { kind: 'ready'; texture: ReturnType<typeof createGlobeTexture> }
  | { kind: 'error'; message: string }
);

self.addEventListener('message', async ({ data }: MessageEvent<PlanetTextureRequest>) => {
  const { key, appearance, width } = data;
  try {
    const texture = await loadOrCreateTerrain(appearance, width,data.view);
    const result: PlanetTextureResult = { kind: 'ready', key, width, texture };
    const transfer = texture.faces ? [...texture.faces, ...(texture.liquidFaces ?? [])].map(face => face.buffer) : [texture.surface.buffer];
    self.postMessage(result, { transfer });
  } catch (error) {
    const result: PlanetTextureResult = { kind: 'error', key, width, message: String(error) };
    self.postMessage(result);
  }
});
