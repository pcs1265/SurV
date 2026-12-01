import type { AtmosphereLayer } from './space-scene';
import { hash, mix, noise, TAU } from './spherical-noise';

export const weatherWidth = 128;
export const weatherHeight = 64;
const stepHours = .05;
const historySteps = 48;
const clamp = (value: number, min = 0, max = 1) => Math.max(min, Math.min(max, value));

interface LayerSimulation {
  step: (tick: number) => void;
  write: (data: Uint8Array, offset: number, blend: number) => void;
}

function cloudSimulation(layer: Extract<AtmosphereLayer, { kind: 'cloud' }>, seed: number): LayerSimulation {
  const count = weatherWidth * weatherHeight;
  const wind = new Float32Array(count * 2);
  const uplift = new Float32Array(count);
  const frontSin = new Float32Array(count);
  const frontCos = new Float32Array(count);
  let vapor = new Float32Array(count), nextVapor = new Float32Array(count);
  let water = new Float32Array(count), nextWater = new Float32Array(count);
  const prevailing = hash(1, 0, 0, seed) > .5 ? 1 : -1;

  for (let row = 0; row < weatherHeight; row++) {
    const latitude = (row / (weatherHeight - 1) - .5) * Math.PI;
    const horizontal = Math.cos(latitude);
    const y = Math.sin(latitude);
    for (let column = 0; column < weatherWidth; column++) {
      const longitude = column * TAU / weatherWidth;
      const x = horizontal * Math.cos(longitude), z = horizontal * Math.sin(longitude);
      const index = row * weatherWidth + column;
      const flow = noise(x * 3, y * 3, z * 3, seed);
      uplift[index] = noise(x * 5, y * 6, z * 5, seed + 1) * .82 + noise(x * 12, y * 12, z * 12, seed + 2) * .18;
      const phase = 3 * longitude + noise(x * 2, y * 2, z * 2, seed + 3) * TAU;
      frontSin[index] = horizontal * Math.sin(phase);
      frontCos[index] = horizontal * Math.cos(phase);
      wind[index * 2] = prevailing * (.4 + .32 * Math.cos(latitude * 5)) + (flow - .5) * .65;
      wind[index * 2 + 1] = (flow - .5) * .8 * horizontal;
      vapor[index] = .41 + .28 * layer.coverage + (uplift[index] - .5) * .32;
    }
  }

  return {
    step(tick) {
      const sin = Math.sin(tick * .075), cos = Math.cos(tick * .075);
      for (let row = 0; row < weatherHeight; row++) {
        for (let column = 0; column < weatherWidth; column++) {
          const index = row * weatherWidth + column;
          const front = sin * frontCos[index] + cos * frontSin[index];
          const x = column - wind[index * 2] - front * .21;
          const y = clamp(row - wind[index * 2 + 1], 0, weatherHeight - 1);
          const x0 = Math.floor(x), y0 = Math.floor(y);
          const left = (x0 + weatherWidth) % weatherWidth;
          const right = (left + 1) % weatherWidth;
          const top = y0 * weatherWidth;
          const bottom = Math.min(y0 + 1, weatherHeight - 1) * weatherWidth;
          const dx = x - x0, dy = y - y0;
          const carriedVapor = mix(mix(vapor[top + left], vapor[top + right], dx), mix(vapor[bottom + left], vapor[bottom + right], dx), dy);
          const carriedWater = mix(mix(water[top + left], water[top + right], dx), mix(water[bottom + left], water[bottom + right], dx), dy);

          // Moist air cools in rising regions. Condensate evaporates in dry air and is lost to precipitation.
          const supply = .38 + .27 * layer.coverage + .29 * (uplift[index] - .5) + .18 * front;
          const moisture = mix(carriedVapor, supply, .105);
          const saturation = .56 - .22 * (uplift[index] - .5) - .077 * front;
          const condensation = .38 * Math.max(0, moisture - saturation);
          const evaporation = Math.min(carriedWater, .29 * Math.max(0, saturation - moisture));
          nextVapor[index] = moisture - condensation + evaporation;
          nextWater[index] = Math.max(0, (carriedWater - evaporation) * .963 + condensation);
        }
      }
      [vapor, nextVapor] = [nextVapor, vapor];
      [water, nextWater] = [nextWater, water];
    },
    write(data, offset, blend) {
      for (let index = 0; index < count; index++) {
        const condensate = mix(nextWater[index], water[index], blend);
        data[offset + index * 4] = Math.round(255 * (1 - Math.exp(-8 * Math.max(0, condensate - .012))));
      }
    },
  };
}

function auroraSimulation(seed: number): LayerSimulation {
  const count = weatherWidth * 2;
  const speed = new Float32Array(count);
  let displacement = new Float32Array(count), nextDisplacement = new Float32Array(count);
  let energy = new Float32Array(count), nextEnergy = new Float32Array(count);

  return {
    step(tick) {
      for (let pole = 0; pole < 2; pole++) {
        const start = pole * weatherWidth;
        const event = Math.floor(tick / 13);
        const pulses = [event, event - 1, event - 2].map(id => {
          const age = (tick - id * 13) / 39;
          return {
            center: hash(id, pole, 0, seed) * weatherWidth,
            width: 4 + hash(id, pole, 1, seed) * 13,
            strength: Math.sin(Math.PI * age) ** 2 * (.6 + .4 * hash(id, pole, 2, seed)),
            direction: hash(id, pole, 3, seed) - .5,
          };
        });
        for (let column = 0; column < weatherWidth; column++) {
          const index = start + column;
          const left = start + (column + weatherWidth - 1) % weatherWidth;
          const right = start + (column + 1) % weatherWidth;
          let input = 0, force = 0;
          for (const pulse of pulses) {
            const delta = column - pulse.center;
            const distance = (delta - weatherWidth * Math.round(delta / weatherWidth)) / pulse.width;
            const precipitation = pulse.strength * Math.exp(-distance * distance);
            input += precipitation;
            force += precipitation * (pulse.direction + .62 * Math.sin(distance * 3.7));
          }
          // Local particle inputs light new arcs and launch damped disturbances around the oval.
          const curvature = displacement[left] + displacement[right] - 2 * displacement[index];
          speed[index] = .87 * speed[index] + .22 * curvature - .036 * displacement[index] + .42 * force;
          nextDisplacement[index] = clamp(displacement[index] + speed[index], -1, 1);
          const upwind = pole === 0 ? left : right;
          nextEnergy[index] = clamp(.87 * mix(energy[index], energy[upwind], .34) + .22 * input);
        }
      }
      [displacement, nextDisplacement] = [nextDisplacement, displacement];
      [energy, nextEnergy] = [nextEnergy, energy];
    },
    write(data, offset, blend) {
      for (let index = 0; index < count; index++) {
        const activity = clamp((mix(nextEnergy[index], energy[index], blend) - .09) * 1.7);
        const bend = mix(nextDisplacement[index], displacement[index], blend);
        const pixel = offset + index * 4;
        data[pixel] = Math.round(255 * (.5 + .5 * bend));
        data[pixel + 1] = Math.round(255 * clamp(.13 + .6 * activity + .18 * Math.abs(bend)));
        data[pixel + 2] = Math.round(255 * activity);
      }
    },
  };
}

export function createAtmosphereSimulation(layers: readonly AtmosphereLayer[], seed: number) {
  const data = new Uint8Array(weatherWidth * weatherHeight * layers.length * 4);
  const models = () => layers.map((layer, index) => layer.kind === 'cloud'
    ? cloudSimulation(layer, seed + (index + 1) * 31337)
    : auroraSimulation(seed + (index + 1) * 31337));
  let simulations = models();
  let tick = -historySteps;
  let lastHours = NaN;

  return {
    data,
    advance(hours: number) {
      if (hours === lastHours) return false;
      const position = hours / stepHours;
      const target = Math.floor(position) + 1;
      // A newly opened system can start at an already-running simulation clock.
      if (target < tick || target - tick > historySteps + 1) {
        simulations = models();
        tick = target - historySteps;
      }
      while (tick < target) {
        tick++;
        for (const simulation of simulations) simulation.step(tick);
      }
      for (const [index, simulation] of simulations.entries()) {
        simulation.write(data, index * weatherWidth * weatherHeight * 4, position - Math.floor(position));
      }
      lastHours = hours;
      return true;
    },
  };
}
