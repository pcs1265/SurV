import { createVortexField, writeParcelMap } from './atmospheric-vortices';
import { circulationResolution, cloudStepSeconds, hasDeepAtmosphere } from './air-column';
import { cloudPressureOrder } from './cloud-field';
import type { AtmosphereLayer, PlanetAppearance } from './space-scene';
import { createCloudTimeline } from './cloud-timeline';
import { auroraSimulation, auroraWidth, auroraCurtainCount, auroraHistorySteps } from './aurora-field';
export { auroraWidth, auroraCurtainCount, initialAuroraState } from './aurora-field';

const auroraTimeScale = .1;
const cloudWidth = 512;
const cloudHeight = 256;
const stepHours = .05;
const cloudTimeScale = stepHours * 3600 / cloudStepSeconds;
const textureFramesPerStep = 64;
// Only reconstruction density changes with the footprint. The carrier
// resolution and time step remain identical across zoom transitions.
export function weatherWidth(radius: number, previous = cloudWidth) {
  return radius >= (previous > cloudWidth ? 96 : 128) ? 1024 : cloudWidth;
}
function cloudGrid() {
  return { width: cloudWidth, height: cloudHeight };
}

interface LayerSimulation {
  step: (tick: number) => void;
  write: (data: Uint8Array, offset: number, blend: number, width?: number) => void;
}

export function initialCloudState(layer: Extract<AtmosphereLayer, { kind: 'cloud' }>, seed: number, planet: PlanetAppearance) {
  const { width, height } = cloudGrid();
  const model = createCloudTimeline(layer, seed, planet, width, height);
  const data = new Uint8Array(width * height * 4);
  model.write(data, 0, 0);
  return { data, width, height };
}

export function atmosphereFrame(hours: number, kind: AtmosphereLayer['kind']) {
  const scale = kind === 'cloud' ? cloudTimeScale : auroraTimeScale;
  return Math.round(hours * scale / stepHours * textureFramesPerStep);
}

export function createAtmosphereSimulation(layers: readonly AtmosphereLayer[], planet: PlanetAppearance, resolution = cloudWidth) {
  const deep = hasDeepAtmosphere(planet);
  const weather = deep || layers.some(layer => layer.kind === 'cloud');
  const clouds = layers.filter(layer => layer.kind === 'cloud');
  const curtains = layers.flatMap((layer,index) => {
    if (layer.kind !== 'aurora') return [];
    const create = () => auroraSimulation(planet.seed + (index+1)*31337, layer.spectrum === 'hydrogen', auroraWidth);
    return [{ create, model: undefined as LayerSimulation | undefined, index,
      tick: -auroraHistorySteps, history: auroraHistorySteps, textureFrame: NaN }];
  });
  let width=0,height=0,cloudHeight=0,deckRow=-1,stride=0;
  let layerRows:number[]=[],cloudRows:number[]=[];
  let data=new Uint8Array(0),packed=new Uint8Array(0);
  function layout(next:number) {
    width=weather?next:auroraWidth;
    cloudHeight=next/2;
    height=0;
    layerRows=layers.map(layer=>{
      const row=height;
      height+=layer.kind==='cloud'?cloudHeight:2*auroraCurtainCount;
      return row;
    });
    cloudRows=layers.flatMap((layer,i)=>layer.kind==='cloud'?[layerRows[i]]:[]);
    if(deep&&!clouds.length){cloudRows.push(height);height+=cloudHeight;}
    deckRow=deep?cloudRows[cloudPressureOrder(clouds)[0]??0]:-1;
    data=new Uint8Array(width*height*4);
    stride=width*cloudHeight*4;
    packed=curtains.length?new Uint8Array(stride*cloudRows.length):data;
  }
  layout(resolution);
  let resized=false;
  let timeline: ReturnType<typeof createCloudTimeline> | undefined;
  const field = weather && planet.physical ? createVortexField(planet.physical,planet.seed,circulationResolution(width)) : undefined;
  let cloudFrame = NaN;
  const storms = () => field ? field(cloudFrame/textureFramesPerStep*cloudStepSeconds) : [];
  return {
    get data(){return data;},get width(){return width;},get height(){return height;},get cloudRows(){return cloudHeight;},
    get layerRows(){return layerRows;},get deckRow(){return deckRow;},storms,
    setResolution(next:number){
      if(next===resolution)return;
      if(circulationResolution(next)!==circulationResolution(resolution))throw new RangeError('Output changes carrier resolution');
      resolution=next;layout(next);resized=true;
    },
    snapshot() {
      const flowRow = field ? height : -1;
      const rows = height + (field ? cloudHeight : 0);
      const pixels = new Uint8Array(width*rows*4);
      pixels.set(data);
      if (field) writeParcelMap(pixels,data.length,width,cloudHeight,storms());
      return { data:pixels, width, height:rows, cloudRows:cloudHeight, layerRows, deckRow, flowRow };
    },
    advance(hours: number, auroraActive = true) {
      let changed = resized;
      const rebuild=resized;resized=false;
      const frame = atmosphereFrame(hours, 'cloud');
      if (weather && (rebuild || frame !== cloudFrame)) {
        timeline ??= createCloudTimeline(clouds, planet.seed + 31337, planet, width, cloudHeight);
        timeline.write(packed, 0, frame / textureFramesPerStep,width,cloudHeight);
        if (packed !== data) cloudRows.forEach((row,i) =>
          data.set(packed.subarray(i*stride,(i+1)*stride),row*width*4));
        cloudFrame = frame;
        changed = true;
      }
      for (const simulation of curtains) {
        if (!auroraActive) {
          if(rebuild && simulation.model && Number.isFinite(simulation.textureFrame)) {
            const position=simulation.textureFrame/textureFramesPerStep;
            simulation.model.write(data,layerRows[simulation.index]*width*4,position-Math.floor(position),width);
          }
          continue;
        }
        const textureFrame = atmosphereFrame(hours, 'aurora');
        if (!rebuild && textureFrame === simulation.textureFrame) continue;
        const position = textureFrame / textureFramesPerStep;
        const whole = Math.floor(position);
        const target = whole + 1;
        // A newly opened system can start at an already-running simulation clock.
        if (target < simulation.tick || target - simulation.tick > simulation.history + 1) {
          // Include both interpolation endpoints, just as at the initial epoch.
          simulation.tick = whole - simulation.history;
          simulation.model = undefined;
        }
        simulation.model ??= simulation.create();
        while (simulation.tick < target) simulation.model.step(++simulation.tick);
        simulation.model.write(data, layerRows[simulation.index] * width * 4, position - whole,width);
        simulation.textureFrame = textureFrame;
        changed = true;
      }
      return changed;
    },
  };
}
