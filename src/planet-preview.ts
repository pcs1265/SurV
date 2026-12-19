import { deckReflectance } from './cloud-climate';
import { parcelOrigin } from './atmospheric-vortices';
import { createAtmosphereSimulation } from './atmosphere-simulation';
import { thermalField, thermalRadiance } from './thermal-radiance';
import { createAtmosphereTexture, layerTextureChannels, orderedAtmosphereLayers } from './atmosphere-layers';
import { auroraBand, auroraBandScales, auroraBands, nitrogenColor } from './aurora-profile';
import { createTexture, terrainRelief } from './terrain';
import { defaultLiquidOptics, liquidF0, previewLiquidReflection, liquidMaterialChannels, decodeLiquidRoughness, decodeLiquidF0 } from './liquid-reflection';
import { mix, TAU } from './spherical-noise';
import { atmosphereLayerThickness, type PlanetAppearance } from './space-scene';
import { linearToDisplay, srgbToLinear } from './hdr-color';

function textureSample(data: Uint8Array | Float32Array, width: number, height: number, stride: number, x: number, y: number, z: number) {
  // Rotate the observation direction consistently for surface and atmosphere.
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
  ) / (data instanceof Float32Array ? 1 : 255);
}

const sun = [-.59, .44, .67] as const;
const solarElevation = (x: number, y: number, z: number) => sun[0] * x + sun[1] * y + sun[2] * z;

function terrainLighting(texture: Uint8Array | Float32Array, width: number, height: number, x: number, y: number, z: number,
  elevation: number) {
  const angle = solarElevation(x, y, z);
  if (angle <= 0) return 0;
  const { heightScale, shadowSteps, shadowStart, shadowStepScale, shadowBias } = terrainRelief;
  const stride = texture instanceof Float32Array ? 1 : 4;
  function heightAt(px: number, py: number, pz: number, radius: number) {
    return textureSample(texture, width, height, stride, px / radius, py / radius, pz / radius)(stride-1) * heightScale;
  }

  const stepSize = TAU / width;
  const tx = sun[0] - angle * x, ty = sun[1] - angle * y, tz = sun[2] - angle * z;
  const front = [x + tx * stepSize, y + ty * stepSize, z + tz * stepSize] as const;
  const back = [x - tx * stepSize, y - ty * stepSize, z - tz * stepSize] as const;
  const slope = (heightAt(...front, Math.hypot(...front)) - heightAt(...back, Math.hypot(...back))) / (2 * stepSize);
  const direct = Math.max(0, angle - slope) / Math.hypot(1, slope);
  if (direct <= 0) return 0;

  const origin = 1 + elevation * heightScale;
  let visibility = 1;
  for (let step = 0; step < shadowSteps; step++) {
    const distance = shadowStart + shadowStepScale * step * step;
    const px = x * origin + sun[0] * distance;
    const py = y * origin + sun[1] * distance;
    const pz = z * origin + sun[2] * distance;
    const radius = Math.hypot(px, py, pz);
    const rayHeight = radius - 1;
    if (rayHeight > heightScale) break;
    const blocker = heightAt(px, py, pz, radius);
    const penumbra = shadowBias + distance * .005;
    const clearance = Math.min(1, Math.max(0, .5 + (rayHeight - blocker + shadowBias) / (2 * penumbra)));
    visibility = Math.min(visibility, clearance * clearance * (3 - 2 * clearance));
    if (visibility <= 0) break;
  }
  return direct * visibility;
}

export function paintPlanetPreview(appearance: PlanetAppearance, canvas: HTMLCanvasElement | OffscreenCanvas, size: number) {
  const layers = orderedAtmosphereLayers(appearance.atmosphere);
  canvas.width = canvas.height = size;
  const context = canvas.getContext('2d');
  if (!context) return;
  const image = context.createImageData(size, size);
  const textureWidth = size * 2, textureHeight = size;
  const layerTextureWidth = size, layerTextureHeight = size / 2;
  const liquidMask = appearance.terrain === 'ocean' ? new Uint8Array(textureWidth * textureHeight * liquidMaterialChannels) : undefined;
  const heights = appearance.terrain !== 'gas' ? new Float32Array(textureWidth*textureHeight) : undefined;
  const texture = createTexture(appearance, textureWidth, textureHeight, liquidMask, heights);
  const liquidOptics = appearance.liquidOptics ?? defaultLiquidOptics;
  const f0 = liquidF0(Math.max(1, liquidOptics.refractiveIndex));
  const field = thermalField(appearance.physical);
  const thermalVisible = field[3]+Math.hypot(field[0],field[1],field[2]) > 350**4;
  const gasGiant = appearance.terrain === 'gas';
  const spectrum = gasGiant ? deckReflectance(layers) : [1, 1, 1];
  const absorption = gasGiant ? appearance.atmosphere?.absorption : undefined;
  // Plane-parallel thumbnail approximation for both legs above a reflector.
  function transmission(channel: number, altitude: number, light: number, view: number) {
    if (!absorption) return 1;
    const column = absorption.opticalDepth[channel] * Math.exp(-altitude / absorption.scaleHeight);
    return Math.exp(-column * (1 / Math.max(.05, light) + 1 / Math.max(.05, view)));
  }
  const deckHeight = Math.max(1e-6, appearance.atmosphere?.molecules.scaleHeight ?? .0004);
  const weather = createAtmosphereSimulation(layers,appearance);
  const masks = createAtmosphereTexture(layers, appearance, layerTextureWidth, layerTextureHeight, weather);
  const shellSize = layerTextureWidth * layerTextureHeight * layerTextureChannels;
  const shells = layers.flatMap((layer, index) => {
    if (layer.kind === 'aurora' && layer.intensity <= 0) return [];
    const mask = masks.subarray(index * shellSize, (index + 1) * shellSize);
    const slices = layer.kind === 'aurora' ? 12 : 1;
    return Array.from({ length: slices }, (_, slice) => {
      const height = (slice + .5) / slices;
      const thickness = atmosphereLayerThickness(layer);
      const radius = 1 + layer.altitude + thickness * height;
      const halfSlice = layer.kind === 'aurora' ? thickness / (2 * slices) : 0;
      let bands: { tint: number[]; peak: number }[] = [];
      if (layer.kind === 'aurora') {
        const scale = layer.intensity / slices;
        const emission = (band: keyof typeof auroraBands, color: readonly number[]) => {
          const strength = scale * auroraBandScales[band] * auroraBand(height, auroraBands[band]);
          return { tint: color.map(value => value * strength), peak: Math.max(...color) * strength };
        };
        bands = layer.spectrum === 'hydrogen'
          ? [emission('hydrogen', layer.color)]
          : [
            emission('oxygenGreen', layer.color),
            emission('oxygenRed', layer.upperColor ?? layer.color),
            emission('nitrogen', nitrogenColor.map(c => c * (layer.nitrogen ?? 1))),
          ];
      }
      return { layer, mask, radius, halfSlice, bands };
    });
  }).sort((a, b) => a.radius - b.radius);
  const storms = weather.storms();
  const c=Math.cos(.23*TAU),s=Math.sin(.23*TAU);
  function origin(x:number,y:number,z:number): [number,number,number] {
    const [px,py,pz]=parcelOrigin(c*z-s*x,-y,s*z+c*x,storms);
    return [c*pz-s*px,-py,c*px+s*pz];
  }
  const deck = weather.deckRow < 0 ? undefined : weather.data.subarray(weather.deckRow*weather.width*4);
  for (let row = 0; row < size; row++) {
    const y = (.5 - (row + .5) / size) * 2.24;
    for (let column = 0; column < size; column++) {
      const x = ((column + .5) / size - .5) * 2.24;
      const radiusSquared = x * x + y * y;
      let alpha = Math.min(1, Math.max(0, .5 + (1 - radiusSquared) * size / 4.48));
      if (gasGiant) {
        const radial = Math.sqrt(radiusSquared);
        const tangentColumn = Math.sqrt(TAU / deckHeight) * Math.exp((1 - radial) / deckHeight);
        alpha = 1 - Math.exp(-tangentColumn);
      }
      const color = [0, 0, 0];
      if (alpha > 0) {
        const surfaceRadius = Math.max(gasGiant ? 1 + 3 * deckHeight : 1, Math.sqrt(radiusSquared));
        const z = Math.sqrt(Math.max(0, surfaceRadius ** 2 - radiusSquared)) / surfaceRadius;
        const normalX = x / surfaceRadius, normalY = y / surfaceRadius;
        const [sampleX,sampleY,sampleZ]=deck ? origin(normalX,normalY,z) : [normalX,normalY,z];
        const sample = textureSample(texture, textureWidth, textureHeight, 4, sampleX, sampleY, sampleZ);
        const direct = gasGiant
          ? Math.max(0, solarElevation(normalX, normalY, z))
          : terrainLighting(heights ?? texture, textureWidth, textureHeight, normalX, normalY, z,
            heights ? textureSample(heights,textureWidth,textureHeight,1,sampleX,sampleY,sampleZ)(0) : sample(3));
        const material = liquidMask ? textureSample(liquidMask, textureWidth, textureHeight, liquidMaterialChannels, normalX, normalY, z) : undefined;
        const liquid = material?.(0) ?? 0;
        let diffuse = direct, specular = 0;
        if (liquid > 0 && direct > 0) {
          const roughness = Math.max(.02, liquidOptics.roughness) * decodeLiquidRoughness(liquid, material?.(1) ?? 0);
          const reflection = previewLiquidReflection([normalX, normalY, z], sun, decodeLiquidF0(liquid, material?.(2) ?? 0, material?.(3) ?? 0, f0), roughness);
          diffuse = direct * mix(1, reflection.diffuse, liquid);
          specular = .9 * liquid * reflection.specular * Math.min(1, direct / Math.max(1e-6, solarElevation(normalX, normalY, z)));
        }
        let cloudTransmission=1;
        if(direct>0){
          for(const {layer,radius,mask} of shells){
            if(layer.kind!=='cloud')continue;
            const cosine=solarElevation(normalX,normalY,z);
            const distance=-cosine+Math.sqrt(Math.max(0,cosine*cosine+radius*radius-1));
            const wx=(normalX+distance*sun[0])/radius,wy=(normalY+distance*sun[1])/radius,wz=(z+distance*sun[2])/radius;
            const cover=textureSample(mask,layerTextureWidth,layerTextureHeight,layerTextureChannels,...origin(wx,wy,wz))(0)*layer.opacity;
            cloudTransmission*=Math.pow(Math.max(.025,1-cover),1/Math.max(.25,cosine));
          }
        }
        const shade = diffuse * .9 * (.20+.80*cloudTransmission);
        const change = deck ? (255*textureSample(deck,weather.width,weather.cloudRows,4,sampleX,sampleY,sampleZ)(3)-128)/127 : 0;
        for (let channel = 0; channel < 3; channel++) {
          const base = srgbToLinear(sample(channel));
          const albedo = mix(base, change > 0 ? 1 : 0, Math.abs(change));
          color[channel] = (albedo * spectrum[channel] * transmission(channel, 0, direct, z) * shade + specular*cloudTransmission) * alpha;
        }
        if (thermalVisible) {
          const a = .23*TAU;
          const thermal = thermalRadiance(field,[z*Math.cos(a)-normalX*Math.sin(a),-normalY,z*Math.sin(a)+normalX*Math.cos(a)]);
          for (let c=0;c<3;c++) color[c]+=thermal[c]*alpha;
        }
      }
      // The thumbnail uses the same surface and layer masks with simplified lighting.
      for (const { layer, radius, halfSlice, mask, bands } of shells) {
        const depthSquared = (radius + halfSlice) ** 2 - radiusSquared;
        if (depthSquared <= 0) continue;
        const front = Math.sqrt(depthSquared);
        const back = halfSlice > 0 ? Math.sqrt(Math.max(0, (radius - halfSlice) ** 2 - radiusSquared)) : front;
        const z = (front + back) * .5;
        const sampleRadius = Math.sqrt(radiusSquared + z * z);
        const direction: [number,number,number] = [x/sampleRadius,y/sampleRadius,z/sampleRadius];
        const sample = textureSample(mask,layerTextureWidth,layerTextureHeight,layerTextureChannels,
          ...(layer.kind === 'cloud' ? origin(...direction) : direction));
        const sun = solarElevation(x / sampleRadius, y / sampleRadius, z / sampleRadius);
        if (layer.kind === 'cloud') {
          const opacity = 1 - (1 - sample(0) * layer.opacity) ** (1 / Math.max(.45, z / radius));
          const shade = Math.max(0, sun) * sample(1) / Math.max(1e-8, sample(0));
          for (let channel = 0; channel < 3; channel++) {
            color[channel] = mix(color[channel], layer.color[channel] * shade * transmission(channel, sampleRadius - 1, sun, z / sampleRadius), opacity);
          }
          alpha = mix(alpha, 1, opacity);
        } else {
          const slant = Math.min(1 / .3, (front - back) / (2 * halfSlice));
          for (let band = 0; band < bands.length; band++) {
            const { tint, peak } = bands[band];
            const glow = sample(band) * slant;
            for (let channel = 0; channel < 3; channel++) color[channel] += tint[channel] * glow;
            alpha = Math.max(alpha, Math.min(1, (glow * peak) ** (1 / 2.2)));
          }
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
  return true;
}
