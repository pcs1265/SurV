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
  write: (data: Uint8Array, offset: number, blend: number) => void;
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
  const grid = { width: resolution, height: resolution/2 };
  const deep = hasDeepAtmosphere(planet);
  const weather = deep || layers.some(layer => layer.kind === 'cloud');
  const width = weather ? grid.width : auroraWidth;
  let height = 0;
  const clouds = layers.filter(layer => layer.kind === 'cloud');
  const layerRows = layers.map(layer => {
    const row = height;
    height += layer.kind === 'cloud' ? grid.height : 2 * auroraCurtainCount;
    return row;
  });
  const curtains = layers.flatMap((layer,index) => {
    if (layer.kind !== 'aurora') return [];
    const create = () => auroraSimulation(planet.seed + (index+1)*31337, layer.spectrum === 'hydrogen', width);
    return [{ create, model: undefined as LayerSimulation | undefined, row: layerRows[index],
      tick: -auroraHistorySteps, history: auroraHistorySteps, textureFrame: NaN }];
  });
  // Keep cloud blocks contiguous during replay, even if aurora rows are interleaved.
  const cloudRows = layers.flatMap((layer,i) => layer.kind === 'cloud' ? [layerRows[i]] : []);
  // Reuse the deepest cloud's free alpha channel, or allocate an empty
  // carrier block when none of the gases reach saturation.
  if (deep && !clouds.length) {
    cloudRows.push(height);
    height += grid.height;
  }
  const deckRow = deep ? cloudRows[cloudPressureOrder(clouds)[0] ?? 0] : -1;
  const data = new Uint8Array(width * height * 4);
  const stride = width * grid.height * 4;
  const packed = curtains.length ? new Uint8Array(stride * cloudRows.length) : data;
  let timeline: ReturnType<typeof createCloudTimeline> | undefined;
  const field = weather && planet.physical ? createVortexField(planet.physical,planet.seed,circulationResolution(width)) : undefined;
  let cloudFrame = NaN;
  const storms = () => field ? field(cloudFrame/textureFramesPerStep*cloudStepSeconds) : [];
  return {
    data, width, height, cloudRows: grid.height,
    layerRows, deckRow, storms,
    snapshot() {
      const flowRow = field ? height : -1;
      const rows = height + (field ? grid.height : 0);
      const pixels = new Uint8Array(width*rows*4);
      pixels.set(data);
      if (field) writeParcelMap(pixels,data.length,width,grid.height,storms());
      return { data:pixels, width, height:rows, cloudRows:grid.height, layerRows, deckRow, flowRow };
    },
    advance(hours: number, auroraActive = true) {
      let changed = false;
      const frame = atmosphereFrame(hours, 'cloud');
      if (weather && frame !== cloudFrame) {
        timeline ??= createCloudTimeline(clouds, planet.seed + 31337, planet, width, grid.height);
        timeline.write(packed, 0, frame / textureFramesPerStep);
        if (packed !== data) cloudRows.forEach((row,i) =>
          data.set(packed.subarray(i*stride,(i+1)*stride),row*width*4));
        cloudFrame = frame;
        changed = true;
      }
      if (!auroraActive) return changed;
      for (const simulation of curtains) {
        const textureFrame = atmosphereFrame(hours, 'aurora');
        if (textureFrame === simulation.textureFrame) continue;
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
        simulation.model.write(data, simulation.row * width * 4, position - whole);
        simulation.textureFrame = textureFrame;
        changed = true;
      }
      return changed;
    },
  };
}
