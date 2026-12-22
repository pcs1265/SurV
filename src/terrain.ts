import { deckPoint, zonalFlow } from './zonal-flow';
import { clamp } from './planets';
import { reliefRange, simulateGeology } from './geology';
import { physicalMaterial, surfaceHistory, surfaceLiquidLimits, surfaceFrostLimits } from './physical-terrain';
import type { PlanetAppearance, Vec3 } from './space-scene';
import { encodeLiquidMaterial, liquidMaterialChannels } from './liquid-reflection';

import { crustAt } from './crust';
import {orderedTerrainTiles,terrainTileRegion,type TerrainTileId} from './engine/streaming/terrain-tiles';
import { mix, noise, TAU } from './spherical-noise';

export const textureWidth = 2048;
export const textureHeight = 1024;
export const terrainRelief = {
  heightScale: reliefRange,
  shadowSteps: 12,
  shadowStart: .003,
  shadowStepScale: .00165,
  shadowBias: .00045,
} as const;
const palettes = {
  ocean: [
    { deep: [17, 53, 92], shallow: [29, 123, 139], grass: [48, 113, 73], stone: [174, 153, 98], snow: [218, 234, 231] },
    { deep: [6, 56, 81], shallow: [51, 194, 177], grass: [94, 130, 73], stone: [229, 214, 164], snow: [231, 252, 250] },
    { deep: [46, 23, 88], shallow: [115, 87, 161], grass: [123, 84, 116], stone: [235, 179, 150], snow: [245, 225, 239] },
    { deep: [16, 61, 55], shallow: [81, 153, 124], grass: [96, 88, 54], stone: [190, 147, 93], snow: [220, 238, 207] },
  ],
  desert: [
    { dark: [85, 38, 37], light: [224, 145, 92], dust: [244, 186, 127] },
    { dark: [103, 75, 63], light: [240, 216, 157], dust: [251, 243, 214] },
    { dark: [46, 27, 63], light: [154, 107, 145], dust: [225, 184, 182] },
    { dark: [57, 45, 28], light: [183, 128, 51], dust: [237, 180, 76] },
  ],
  gas: [
    { dark: [61, 40, 103], light: [213, 183, 213], cloud: [251, 215, 184] },
    { dark: [31, 63, 117], light: [114, 194, 222], cloud: [196, 246, 227] },
    { dark: [98, 43, 24], light: [228, 160, 89], cloud: [255, 225, 164] },
    { dark: [45, 73, 61], light: [158, 196, 144], cloud: [227, 241, 189] },
  ],
  ice: [
    { dark: [42, 90, 150], light: [186, 225, 237], fissure: [22, 58, 119] },
    { dark: [32, 101, 112], light: [176, 246, 218], fissure: [12, 62, 76] },
    { dark: [97, 63, 116], light: [230, 201, 238], fissure: [45, 25, 90] },
    { dark: [98, 111, 124], light: [243, 241, 222], fissure: [61, 61, 106] },
  ],
  rock: [
    { dark: [20, 20, 28], light: [94, 74, 71], mineral: [242, 89, 33] },
    { dark: [35, 24, 41], light: [136, 99, 115], mineral: [237, 128, 82] },
    { dark: [26, 35, 43], light: [100, 137, 134], mineral: [178, 220, 131] },
    { dark: [47, 30, 21], light: [169, 119, 71], mineral: [251, 191, 74] },
  ],
};

// Worker-local, bounded across LOD changes. Cache only the sampler and
// deposit fields. The shared topology remains live until worker shutdown.
let recent: { key:string; history:ReturnType<typeof simulateGeology> } | undefined;
export function releaseSurfaceHistory() { recent=undefined; }

export function historyFor(planet: PlanetAppearance) {
  if (planet.terrain === 'gas') return;
  const key=JSON.stringify([planet.seed,planet.physical ?? null]);
  if (recent?.key===key) return recent.history;
  const history=planet.physical ? surfaceHistory(planet.physical,planet.seed)
    : simulateGeology(planet.seed, {
      radiusKm:1700, gravity:1.6, pressureBar:0, iceFraction:0, activity:0, reliefScale:2,
    }, (x,y,z)=>crustAt(planet.seed,x,y,z).base-.48);
  recent={key,history};
  return history;
}

function paintPixel(buffer: Uint8Array, offset: number, low: number[], high: number[], weight: number, overlay = high, opacity = 0) {
  for (let channel = 0; channel < 3; channel++) {
    buffer[offset + channel] = Math.round(mix(mix(low[channel], high[channel], weight), overlay[channel], opacity));
  }
}

export function createTexture(planet: PlanetAppearance, width = textureWidth, height = textureHeight, liquidMask?: Uint8Array, heights?: Float32Array) {
  return paintTerrain(planet, width, height, undefined, width, liquidMask, undefined, historyFor(planet), heights);
}

// Filterable WebGL2 RGBA16F. Convert normalized samples once, before
// transfer to the renderer. The linear height never passes through RGBA8.
function halfUnit(value: number) {
  if (value < 2 ** -14) return Math.round(value * 2 ** 24);
  const exponent = Math.floor(Math.log2(value));
  return (exponent+14)*1024 + Math.round(value * 2 ** (10-exponent));
}
const halfColor = Uint16Array.from({ length: 256 }, (_, i) => halfUnit(i/255));

export function createGlobeTexture(planet: PlanetAppearance, width = textureWidth) {
  if (planet.terrain === 'gas') {
    const height = width / 2;
    return { surface: createTexture(planet, width, height), width, height };
  }
  // Match the angular resolution of the longitude map around the center of each face.
  const size = Math.round(width * 5 / 16);
  const liquidFaces = planet.terrain === 'ocean' ? Array.from({ length: 6 }, () => new Uint8Array(size * size * liquidMaterialChannels)) : undefined;
  const history = historyFor(planet);
  const faces = Array.from({ length: 6 }, (_, face) => {
    const packed = new Uint16Array(size*size*4);
    const bytes = paintTerrain(planet, size, size, face, width, liquidFaces?.[face], packed, history);
    for (let i=0; i<bytes.length; i++) {
      if (i%4 !== 3) packed[i] = halfColor[bytes[i]];
    }
    return packed;
  });
  return { faces, size, liquidFaces };
}

// Render a subregion using the exact same texel centres and physical
// sampler as a full cube face at the equivalent angular resolution.
// The output preserves linear half-float relief and the liquid channels.
export function createTerrainTile(planet:PlanetAppearance,id:TerrainTileId,size=64,detailWidthOverride?:number,gutter=0){
  if(planet.terrain==='gas')throw new RangeError('Gas decks do not use solid terrain tiles');
  const region=terrainTileRegion(id,size);
  if(!Number.isInteger(gutter)||gutter<0||gutter>4)throw new RangeError('Invalid terrain tile gutter');
  const detailWidth=detailWidthOverride??Math.round(region.fullSize*16/5);
  const storageSize=size+2*gutter;
  const surface=new Uint16Array(storageSize*storageSize*4);
  const liquid=planet.terrain==='ocean'?new Uint8Array(storageSize*storageSize*liquidMaterialChannels):undefined;
  // Evaluate the same full-face texel grid, extending by the gutter.
  // At cube face boundaries the sparse shader still fades to its parent.
  const bytes=paintTerrain(planet,storageSize,storageSize,id.face,detailWidth,liquid,surface,historyFor(planet),undefined,
    {...region,offsetX:region.offsetX-gutter,offsetY:region.offsetY-gutter});
  for(let i=0;i<bytes.length;i++)if(i%4!==3)surface[i]=halfColor[bytes[i]];
  return {id:{...id},size:storageSize,surface,liquid};
}

// Assemble a quality-identical cube from bounded temporary tile buffers.
// A complete cube is still required for seamless hardware mip filtering,
// existing horizon baking and atomic publication to the renderer.
export function createTiledGlobeTexture(planet:PlanetAppearance,width=textureWidth,view?:Vec3){
  if(planet.terrain==='gas')return createGlobeTexture(planet,width);
  const size=Math.round(width*5/16);
  let tileSize=size,level=0;
  while(tileSize>80&&tileSize%2===0){tileSize/=2;level++;}
  if(tileSize>256||tileSize<2||level>5)return createGlobeTexture(planet,width);
  const faces=Array.from({length:6},()=>new Uint16Array(size*size*4));
  const liquidFaces=planet.terrain==='ocean'?Array.from({length:6},()=>new Uint8Array(size*size*liquidMaterialChannels)):undefined;
  for(const id of orderedTerrainTiles(level,view)){
    const tile=createTerrainTile(planet,id,tileSize,width);
    for(let row=0;row<tileSize;row++){
      const destination=(id.y*tileSize+row)*size+id.x*tileSize;
      faces[id.face].set(tile.surface.subarray(row*tileSize*4,(row+1)*tileSize*4),destination*4);
      if(tile.liquid)liquidFaces![id.face].set(tile.liquid.subarray(row*tileSize*liquidMaterialChannels,(row+1)*tileSize*liquidMaterialChannels),destination*liquidMaterialChannels);
    }
  }
  return {faces,size,liquidFaces};
}

function cubeDirection(face: number, u: number, v: number, scale: number): Vec3 {
  // WebGL face order and axes, with v increasing from the first uploaded row.
  switch (face) {
    case 0: return [scale, -v * scale, -u * scale];
    case 1: return [-scale, -v * scale, u * scale];
    case 2: return [u * scale, scale, v * scale];
    case 3: return [u * scale, -scale, -v * scale];
    case 4: return [u * scale, -v * scale, scale];
    default: return [-u * scale, -v * scale, -scale];
  }
}

function paintTerrain(planet: PlanetAppearance, width: number, height: number, face?: number, detailWidth = width, liquidMask?: Uint8Array,
  packed?: Uint16Array, history = historyFor(planet), heights?: Float32Array,
  region?:ReturnType<typeof terrainTileRegion>) {
  // Solid surfaces store linear relief height in the fourth channel.
  const texture = new Uint8Array(width * height * 4);
  const longitudes = Array.from({ length: width }, (_, column) => {
    const angle = column * TAU / width;
    return { angle, cos: Math.cos(angle), sin: Math.sin(angle) };
  });
  const { seed, surfaceVariant = 0 } = planet;
  const flow = planet.physical ? zonalFlow(planet.physical) : { waveNumber: 10, coherence: .8, drift: 0 };
  const ocean = planet.terrain === 'ocean';
  const liquidLimits = planet.physical ? surfaceLiquidLimits(planet.physical) : [];
  const frostLimits = planet.physical ? surfaceFrostLimits(planet.physical) : undefined;
  // Store only band brightness. The moving deck and clouds share a
  // linear reflectance spectrum before atmospheric transfer.
  const physicalGasPalette = planet.physical && planet.terrain === 'gas' ? {
    dark: [104, 104, 104], light: [247, 247, 247], cloud: [235, 235, 235],
  } : undefined;
  const detailWeight = clamp((detailWidth - 192) / 384, 0, 1);
  const fineWeight = clamp((detailWidth - 768) / 768, 0, 1);

  for (let row = 0; row < height; row++) {
    const latitude = (row / (height - 1) - .5) * Math.PI;
    const y = Math.sin(latitude);
    const radius = Math.cos(latitude);
    const v = 2 * (row + (region?.offsetY??0) + .5) / (region?.fullSize??height) - 1;
    const cubeY = face === 2 ? 1 : face === 3 ? -1 : -v;
    const centerY = face === undefined ? y : cubeY / Math.sqrt(1 + v * v);
    for (let column = 0; column < width; column++) {
      const longitude = longitudes[column];
      const u = 2 * (column + (region?.offsetX??0) + .5) / (region?.fullSize??width) - 1;
      const [x, y, z] = face === undefined
        ? [radius * longitude.cos, centerY, radius * longitude.sin]
        : cubeDirection(face, u, v, 1 / Math.sqrt(1 + u * u + v * v));
      const offset = (row * width + column) * 4;
      const grain = (detailWeight > 0 ? detailWeight * (noise(x * 113, y * 113, z * 113, seed + 8) - .5) : 0)
        + (fineWeight > 0 ? fineWeight * .35 * (noise(x * 235, y * 235, z * 235, seed + 83) - .5) : 0);
      if (planet.physical && history) {
        const material = physicalMaterial(planet.physical, seed, x, y, z, grain, history, liquidLimits, frostLimits);
        texture.set(material.color, offset);
        if (heights) heights[offset/4] = material.height;
        if (packed) packed[offset+3] = halfUnit(material.height);
        else texture[offset+3] = Math.round(material.height * 255);
        if (liquidMask) encodeLiquidMaterial(liquidMask, offset / 4, material.liquid, material.roughness, material.f0);
        continue;
      }
      if (planet.terrain === 'gas') {
        const palette = physicalGasPalette ?? palettes.gas[surfaceVariant];
        const { shade, cloud } = deckPoint(x,y,z,seed,flow);
        paintPixel(texture, offset, palette.dark, palette.light, clamp(shade,0,1), palette.cloud, clamp(cloud,0,1));
        continue;
      }
      // Compatibility inputs without formation data use the same history.
      if (!history) throw new Error('Missing solid history');
      const sample=history.sample(x,y,z);
      const elevation=sample.heightKm/history.scaleKm;
      const palette=palettes[planet.terrain][surfaceVariant];
      const wet=ocean && elevation<0;
      const shade=clamp(.5+elevation+.25*sample.ejecta+.08*grain,0,1);
      if ('deep' in palette) {
        paintPixel(texture,offset,wet ? palette.deep : palette.grass,wet ? palette.shallow : palette.stone,shade);
        if (liquidMask) encodeLiquidMaterial(liquidMask,offset/4,Number(wet),1);
      } else paintPixel(texture,offset,palette.dark,palette.light,shade);
      const height=clamp(((wet ? 0 : elevation)+.48)*history.scaleKm/(history.radiusKm*reliefRange),0,1);
      if (packed) packed[offset+3]=halfUnit(height);
      if (heights) heights[offset/4]=height;
      texture[offset+3]=Math.round(height*255);
    }
  }
  return texture;
}
