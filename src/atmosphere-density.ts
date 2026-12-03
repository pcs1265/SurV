import { DataTexture, DataUtils, HalfFloatType, LinearFilter, RGBAFormat, type Vector2, type Vector3 } from 'three';
import { cloudDeckScaleHeight } from './space-scene';

// WebGL2 guarantees filtering of RGBA16F textures and at least 2048 texels
// per dimension. No float color-buffer or float-linear extension is needed.
const width = 2048;
const lowerRadius = 1 - 5 * cloudDeckScaleHeight;

export function createAtmosphereDensityTexture(scaleHeights: Vector3, atmosphereRadius: number, gasGiant: boolean, emissionLayer: Vector2) {
  const data = new Uint16Array(width * 2 * 4);
  for (let row = 0; row < 2; row++) {
    const low = row === 0 ? lowerRadius : 1;
    const high = row === 0 ? 1 : atmosphereRadius;
    for (let i = 0; i < width; i++) {
      const radius = low + (high - low) * i / (width - 1);
      const altitude = Math.max(0, radius - 1);
      const index = (row * width + i) * 4;
      data[index] = DataUtils.toHalfFloat(Math.exp(-altitude / scaleHeights.x));
      data[index + 1] = DataUtils.toHalfFloat(Math.exp(-altitude / scaleHeights.y));
      data[index + 2] = DataUtils.toHalfFloat(Math.exp(-altitude / scaleHeights.z));
      // Normalize the deck density before quantization. Keep the kink at
      // radius 1 on a row boundary rather than filtering across it.
      const airglowHeight = (radius - 1 - emissionLayer.x) / Math.max(1e-8, emissionLayer.y);
      // Rocky planets have no main deck: use its channel for airglow.
      data[index + 3] = DataUtils.toHalfFloat(gasGiant
        ? Math.exp(Math.max(-20, Math.min(5, (1 - radius) / cloudDeckScaleHeight)))
        : Math.exp(-airglowHeight * airglowHeight));
    }
  }
  const texture = new DataTexture(data, width, 2, RGBAFormat, HalfFloatType);
  texture.minFilter = texture.magFilter = LinearFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

export const atmosphereDensityLookup = /* glsl */ `
  uniform highp sampler2D atmosphereDensityMap;
  const float densityWidth = ${width.toFixed(1)};
  const float densityLowerRadius = ${lowerRadius.toFixed(6)};

  vec4 sampleAtmosphereDensity(float radius) {
    // Below the lower radius both the gas and the deck are clamped by the
    // original equations. The two rows meet exactly at radius 1.
    bool upper = radius >= 1.0;
    float t = upper
      ? (radius - 1.0) / max(1e-8, atmosphereRadius - 1.0)
      : (radius - densityLowerRadius) / (1.0 - densityLowerRadius);
    vec2 uv = vec2((clamp(t, 0.0, 1.0) * (densityWidth - 1.0) + 0.5) / densityWidth,
      upper ? 0.75 : 0.25);
    return textureLod(atmosphereDensityMap, uv, 0.0);
  }
`;
