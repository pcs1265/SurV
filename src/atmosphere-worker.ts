import { prepareOptionalWasm } from './surface-wasm';
import { createAtmosphereSimulation } from './atmosphere-simulation';
import type { AtmosphereLayer, PlanetAppearance } from './space-scene';

export type AtmosphereAtlas = ReturnType<ReturnType<typeof createAtmosphereSimulation>['snapshot']>;

export type AtmosphereRequest =
  | { id: number; hours: number; auroraActive: boolean; resolution?: number; input?: { layers: readonly AtmosphereLayer[]; appearance: PlanetAppearance; resolution: number } }
  | { id: number; release: true };

export interface AtmosphereResult {
  id: number;
  atlas?: AtmosphereAtlas;
}

const simulations = new Map<number, ReturnType<typeof createAtmosphereSimulation>>();
const ready = prepareOptionalWasm();
self.addEventListener('message', async ({ data }: MessageEvent<AtmosphereRequest>) => {
  await ready;
  const { id } = data;
  if ('release' in data) {
    simulations.delete(id);
    return;
  }

  let simulation = simulations.get(id);
  if (data.input) {
    simulation = createAtmosphereSimulation(data.input.layers, data.input.appearance,data.input.resolution);
    simulations.set(id, simulation);
  }
  if(data.resolution!==undefined)simulation?.setResolution(data.resolution);
  const result: AtmosphereResult = { id };
  if (simulation?.advance(data.hours, data.auroraActive)) {
    result.atlas = simulation.snapshot();
    self.postMessage(result, { transfer: [result.atlas.data.buffer] });
  } else self.postMessage(result);
});
