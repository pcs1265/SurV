import { createAtmosphereSimulation } from './atmosphere-simulation';
import type { AtmosphereLayer, PlanetAppearance } from './space-scene';

export type AtmosphereAtlas = Pick<ReturnType<typeof createAtmosphereSimulation>, 'data' | 'width' | 'height' | 'cloudRows' | 'layerRows'>;

export type AtmosphereRequest =
  | { id: number; hours: number; auroraActive: boolean; input?: { layers: readonly AtmosphereLayer[]; appearance: PlanetAppearance } }
  | { id: number; release: true };

export interface AtmosphereResult {
  id: number;
  atlas?: AtmosphereAtlas;
}

const simulations = new Map<number, ReturnType<typeof createAtmosphereSimulation>>();
self.addEventListener('message', ({ data }: MessageEvent<AtmosphereRequest>) => {
  const { id } = data;
  if ('release' in data) {
    simulations.delete(id);
    return;
  }

  let simulation = simulations.get(id);
  if (data.input) {
    simulation = createAtmosphereSimulation(data.input.layers, data.input.appearance);
    simulations.set(id, simulation);
  }
  const result: AtmosphereResult = { id };
  if (simulation?.advance(data.hours, data.auroraActive)) {
    const { width, height, cloudRows, layerRows } = simulation;
    const pixels = simulation.data.slice();
    result.atlas = { data: pixels, width, height, cloudRows, layerRows };
    self.postMessage(result, { transfer: [pixels.buffer] });
  } else self.postMessage(result);
});
