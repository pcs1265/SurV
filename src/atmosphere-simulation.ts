import type { AtmosphereLayer, PlanetAppearance } from './space-scene';
import { createCloudField } from './cloud-field';
import { auroraSimulation, auroraWidth, auroraCurtainCount, auroraHistorySteps } from './aurora-field';
export { auroraWidth, auroraCurtainCount, initialAuroraState } from './aurora-field';

const auroraTimeScale = .1;
const cloudWidth = 256;
const cloudHeight = 128;
const stepHours = .05;
const cloudTimeScale = .16;
const cloudHistorySteps = 24;
const textureFramesPerStep = 64;
// Every cloud uses the same grid; the former terrain-selected 2x allocation is removed.
function cloudGrid() {
  return { width: cloudWidth, height: cloudHeight };
}

interface LayerSimulation {
  step: (tick: number) => void;
  write: (data: Uint8Array, offset: number, blend: number) => void;
}

export function initialCloudState(layer: Extract<AtmosphereLayer, { kind: 'cloud' }>, seed: number, planet: PlanetAppearance) {
  const { width, height } = cloudGrid();
  const model = createCloudField(layer, seed, planet, width, height);
  const data = new Uint8Array(width * height * 4);
  for (let tick = 1 - cloudHistorySteps; tick <= 1; tick++) model.step(tick);
  model.write(data, 0, 0);
  return { data, width, height };
}

export function atmosphereFrame(hours: number, kind: AtmosphereLayer['kind']) {
  const scale = kind === 'cloud' ? cloudTimeScale : auroraTimeScale;
  return Math.round(hours * scale / stepHours * textureFramesPerStep);
}

export function createAtmosphereSimulation(layers: readonly AtmosphereLayer[], planet: PlanetAppearance) {
  const grid = cloudGrid();
  const width = layers.some(layer => layer.kind === 'cloud') ? grid.width : auroraWidth;
  let height = 0;
  const simulations = layers.map((layer, index) => {
    const row = height;
    height += layer.kind === 'cloud' ? grid.height : 2 * auroraCurtainCount;
    const layerSeed = planet.seed + (index + 1) * 31337;
    const create = () => layer.kind === 'cloud'
      ? createCloudField(layer, layerSeed, planet, width, grid.height)
      : auroraSimulation(layerSeed, layer.spectrum === 'hydrogen', width);
    const history = layer.kind === 'cloud' ? cloudHistorySteps : auroraHistorySteps;
    return {
      create, model: undefined as LayerSimulation | undefined, row, tick: -history, history, textureFrame: NaN,
      kind: layer.kind,
    };
  });

  const data = new Uint8Array(width * height * 4);
  return {
    data, width, height, cloudRows: grid.height,
    layerRows: simulations.map(simulation => simulation.row),
    advance(hours: number, auroraActive = true) {
      let changed = false;
      for (const simulation of simulations) {
        if (simulation.kind === 'aurora' && !auroraActive) continue;
        const textureFrame = atmosphereFrame(hours, simulation.kind);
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
