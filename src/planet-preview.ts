import { createAtmosphereTexture, layerTextureHeight, layerTextureWidth, orderedAtmosphereLayers } from './atmosphere-layers';
import { createTexture } from './terrain';
import { mix, TAU } from './spherical-noise';
import { cloudDeckScaleHeight, type PlanetAppearance } from './space-scene';
import { linearToDisplay, srgbToLinear } from './hdr-color';

const previews = new Map<string, string>();
const size = 124;
const textureWidth = 256;
const textureHeight = 128;

function textureSample(data: Uint8Array, width: number, height: number, stride: number, x: number, y: number, z: number) {
  const longitude = Math.atan2(x, z) / TAU + .23;
  const latitude = Math.asin(Math.max(-1, Math.min(1, -y))) / Math.PI + .5;
  const u = (longitude * width + width) % width;
  const v = latitude * (height - 1);
  const left = Math.floor(u), top = Math.floor(v);
  const right = (left + 1) % width, bottom = Math.min(height - 1, top + 1);
  const du = u - left, dv = v - top;
  return (channel: number) => mix(
    mix(data[(top * width + left) * stride + channel], data[(top * width + right) * stride + channel], du),
    mix(data[(bottom * width + left) * stride + channel], data[(bottom * width + right) * stride + channel], du),
    dv,
  ) / 255;
}

const solarElevation = (x: number, y: number, z: number) => -.59 * x + .44 * y + .67 * z;

export function generatedPlanetPreview(appearance: PlanetAppearance) {
  const layers = orderedAtmosphereLayers(appearance.atmosphere);
  const key = JSON.stringify([appearance.terrain, appearance.seed, appearance.surfaceVariant, layers]);
  const cached = previews.get(key);
  if (cached) return cached;

  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const context = canvas.getContext('2d');
  if (!context) return;
  const image = context.createImageData(size, size);
  const texture = createTexture(appearance, textureWidth, textureHeight);
  const gasGiant = appearance.terrain === 'gas';
  const masks = createAtmosphereTexture(layers, appearance.seed);
  const shellSize = layerTextureWidth * layerTextureHeight;
  const shells = layers.map((layer, index) => ({
    layer, radius: 1 + layer.altitude, mask: masks.subarray(index * shellSize, (index + 1) * shellSize),
  })).reverse();
  for (let row = 0; row < size; row++) {
    const y = (.5 - (row + .5) / size) * 2.24;
    for (let column = 0; column < size; column++) {
      const x = ((column + .5) / size - .5) * 2.24;
      const radiusSquared = x * x + y * y;
      let alpha = Math.min(1, Math.max(0, (1 - radiusSquared) * 64));
      if (gasGiant) {
        const radial = Math.sqrt(radiusSquared);
        const tangentColumn = Math.sqrt(TAU / cloudDeckScaleHeight) * Math.exp((1 - radial) / cloudDeckScaleHeight);
        alpha = 1 - Math.exp(-tangentColumn);
      }
      const color = [0, 0, 0];
      if (alpha > 0) {
        const surfaceRadius = gasGiant ? Math.max(1.025, Math.sqrt(radiusSquared)) : 1;
        const z = Math.sqrt(Math.max(0, surfaceRadius ** 2 - radiusSquared)) / surfaceRadius;
        const normalX = x / surfaceRadius, normalY = y / surfaceRadius;
        const sample = textureSample(texture, textureWidth, textureHeight, 4, normalX, normalY, z);
        const shade = .028 + Math.max(0, solarElevation(normalX, normalY, z)) * .9;
        for (let channel = 0; channel < 3; channel++) color[channel] = srgbToLinear(sample(channel)) * shade * alpha;
      }
      // The thumbnail uses the same surface and layer masks with simplified lighting.
      for (const { layer, radius, mask } of shells) {
        const depthSquared = radius * radius - radiusSquared;
        if (depthSquared <= 0) continue;
        const z = Math.sqrt(depthSquared);
        const sample = textureSample(mask, layerTextureWidth, layerTextureHeight, 1, x / radius, y / radius, z / radius)(0);
        const sun = solarElevation(x / radius, y / radius, z / radius);
        const slant = 1 / Math.max(.3, z / radius);
        if (layer.kind === 'cloud') {
          const opacity = 1 - (1 - sample * layer.opacity) ** slant;
          const shade = .005 + Math.max(0, sun);
          for (let channel = 0; channel < 3; channel++) {
            color[channel] = mix(color[channel], layer.color[channel] * shade, opacity);
          }
          alpha = mix(alpha, 1, opacity);
        } else {
          const glow = sample * layer.intensity * slant * (1 - .84 * Math.min(1, Math.max(0, (sun + .25) / .55)));
          for (let channel = 0; channel < 3; channel++) color[channel] += layer.color[channel] * glow;
          alpha = Math.max(alpha, Math.min(1, glow ** (1 / 2.2)));
        }
      }
      if (alpha <= 0) continue;
      const pixel = (row * size + column) * 4;
      for (let channel = 0; channel < 3; channel++) color[channel] /= alpha;
      linearToDisplay(color);
      for (let channel = 0; channel < 3; channel++) {
        image.data[pixel + channel] = 255 * color[channel];
      }
      image.data[pixel + 3] = alpha * 255;
    }
  }
  context.putImageData(image, 0, 0);
  const preview = canvas.toDataURL();
  if (previews.size >= 40) previews.delete(previews.keys().next().value!);
  previews.set(key, preview);
  return preview;
}
