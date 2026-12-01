import { createTexture } from './terrain';
import type { PlanetAppearance } from './space-scene';

const previews = new Map<string, string>();
const size = 124;
const textureWidth = 256;
const textureHeight = 128;

export function generatedPlanetPreview(appearance: PlanetAppearance) {
  const key = `${appearance.terrain}:${appearance.seed}:${appearance.surfaceVariant ?? 0}:${appearance.cloudAltitude ?? 0}`;
  const cached = previews.get(key);
  if (cached) return cached;

  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const context = canvas.getContext('2d');
  if (!context) return;
  const image = context.createImageData(size, size);
  const texture = createTexture(appearance, textureWidth, textureHeight);
  for (let row = 0; row < size; row++) {
    const y = (.5 - (row + .5) / size) * 2.14;
    for (let column = 0; column < size; column++) {
      const x = ((column + .5) / size - .5) * 2.14;
      const radiusSquared = x * x + y * y;
      if (radiusSquared >= 1) continue;
      const z = Math.sqrt(1 - radiusSquared);
      const longitude = Math.atan2(x, z) / (2 * Math.PI) + .23;
      const latitude = Math.asin(-y) / Math.PI + .5;
      const u = (longitude * textureWidth + textureWidth) % textureWidth;
      const v = latitude * (textureHeight - 1);
      const columnStart = Math.floor(u), rowStart = Math.floor(v);
      const columnEnd = (columnStart + 1) % textureWidth;
      const rowEnd = Math.min(textureHeight - 1, rowStart + 1);
      const du = u - columnStart, dv = v - rowStart;
      const top = rowStart * textureWidth, bottom = rowEnd * textureWidth;
      const sample = (channel: number) =>
        (texture[(top + columnStart) * 4 + channel] * (1 - du) + texture[(top + columnEnd) * 4 + channel] * du) * (1 - dv)
        + (texture[(bottom + columnStart) * 4 + channel] * (1 - du) + texture[(bottom + columnEnd) * 4 + channel] * du) * dv;
      const pixel = (row * size + column) * 4;
      const clouds = appearance.cloudAltitude ? sample(3) / 255 * .75 : 0;
      const sunlight = Math.max(0, -.59 * x + .44 * y + .67 * z);
      const shade = Math.sqrt(.028 + sunlight * .9);
      for (let channel = 0; channel < 3; channel++) {
        image.data[pixel + channel] = (sample(channel) * (1 - clouds) + 236 * clouds) * shade;
      }
      image.data[pixel + 3] = Math.min(1, (1 - radiusSquared) * 64) * 255;
    }
  }
  context.putImageData(image, 0, 0);
  const preview = canvas.toDataURL();
  if (previews.size >= 40) previews.delete(previews.keys().next().value!);
  previews.set(key, preview);
  return preview;
}
