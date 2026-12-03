import type { AtmosphereLayer, PlanetAppearance } from './space-scene';
import { oceanElevation } from './terrain';
import { hash, mix, noise, TAU } from './spherical-noise';
import { auroraBandOffsets, auroraLatitudeRange } from './aurora-profile';

export const auroraCurtainCount = auroraBandOffsets.length;
const auroraTimeScale = .1;
export const auroraWidth = 256;
const cloudWidth = 256;
const cloudHeight = 128;
const stepHours = .05;
const cloudTimeScale = .16;
const historySteps = 48;
const cloudHistorySteps = 24;
const textureFramesPerStep = 64;
const clamp = (value: number, min = 0, max = 1) => Math.max(min, Math.min(max, value));

function cloudGrid(planet: PlanetAppearance) {
  const resolution = planet.terrain === 'ocean' ? 2 : 1;
  return { width: cloudWidth * resolution, height: cloudHeight * resolution };
}

interface LayerSimulation {
  step: (tick: number) => void;
  write: (data: Uint8Array, offset: number, blend: number) => void;
}

function stratifiedClouds(
  layer: Extract<AtmosphereLayer, { kind: 'cloud' }>, seed: number, width: number, height: number,
): LayerSimulation {
  const zonal = layer.circulation === 'jets';
  const density = new Float32Array(width * height);
  const drift = new Float32Array(height);
  const phase = hash(0, 1, 0, seed) * TAU;
  for (let row = 0; row < height; row++) {
    const latitude = (row / (height - 1) - .5) * Math.PI;
    const ring = Math.cos(latitude);
    const y = Math.sin(latitude);
    const jetPhase = latitude * (18 + 8 * hash(1, 0, 0, seed)) + phase;
    drift[row] = (zonal ? 1.45 * Math.sin(jetPhase) : .36 + .27 * Math.cos(latitude * 5)) * ring;
    for (let column = 0; column < width; column++) {
      const longitude = column / width * TAU;
      const x = Math.cos(longitude) * ring, z = Math.sin(longitude) * ring;
      const eddy = noise(x * 4, y * 9, z * 4, seed);
      const filament = noise(x * 7, y * 38, z * 7, seed + 1);
      const band = .5 + .5 * Math.cos(jetPhase + (eddy - .5) * 2.4 * ring);
      const field = zonal ? .68 * band + .32 * filament : .48 * eddy + .52 * filament;
      const threshold = (zonal ? .59 : .72) - layer.coverage * .38;
      density[row * width + column] = clamp((field - threshold) / (zonal ? .52 : .32));
    }
  }
  let tick = 1;
  return {
    step(nextTick) { tick = nextTick; },
    write(data, offset, blend) {
      for (let row = 0; row < height; row++) {
        const shift = ((tick - 1 + blend) * drift[row] % width + width) % width;
        const start = Math.floor(shift);
        for (let column = 0; column < width; column++) {
          const left = (column + start) % width;
          const right = (left + 1) % width;
          const index = offset + (row * width + column) * 4;
          const amount = mix(density[row * width + left], density[row * width + right], shift - start);
          data[index] = Math.round(amount * 255);
          data[index + 1] = Math.round((zonal ? .2 + .25 * amount : .1 + .3 * amount) * 255);
        }
      }
    },
  };
}

function cloudSimulation(
  layer: Extract<AtmosphereLayer, { kind: 'cloud' }>, seed: number, planet: PlanetAppearance, width: number, height: number,
): LayerSimulation {
  if (layer.circulation === 'jets' || layer.circulation === 'sheets') {
    return stratifiedClouds(layer, seed, width, height);
  }
  // Keep the wind's angular velocity and convergence at the same physical scale on either grid.
  const longitudeScale = width / cloudWidth;
  const latitudeScale = (height - 1) / (cloudHeight - 1);
  const count = width * height;
  const wind = new Float32Array(count * 2);
  const uplift = new Float32Array(count);
  const frontSin = new Float32Array(count);
  const frontCos = new Float32Array(count);
  let vapor = new Float32Array(count), nextVapor = new Float32Array(count);
  let water = new Float32Array(count), nextWater = new Float32Array(count);
  const moistureSource = new Float32Array(count);
  let warmth = new Float32Array(count), nextWarmth = new Float32Array(count);
  const ocean = planet.terrain === 'ocean';
  const variant = planet.surfaceVariant ?? 0;
  const prevailing = hash(1, 0, 0, seed) > .5 ? 1 : -1;

  for (let row = 0; row < height; row++) {
    const latitude = (row / (height - 1) - .5) * Math.PI;
    const horizontal = Math.cos(latitude);
    const y = Math.sin(latitude);
    for (let column = 0; column < width; column++) {
      const longitude = column * TAU / width;
      const x = horizontal * Math.cos(longitude), z = horizontal * Math.sin(longitude);
      const index = row * width + column;
      const flow = noise(x * 3, y * 3, z * 3, seed);
      const eddy = noise(x * 14, y * 14, z * 14, seed + 2);
      const convergence = noise(x * 5, y * 7, z * 5, seed + 1);
      const turbulence = noise(x * 29, y * 29, z * 29, seed + 4);
      uplift[index] = .55 * convergence + .29 * eddy + .16 * turbulence;
      const phase = 3 * longitude + noise(x * 2, y * 2, z * 2, seed + 3) * TAU;
      frontSin[index] = horizontal * Math.sin(phase);
      frontCos[index] = horizontal * Math.cos(phase);
      wind[index * 2] = prevailing * (.8 + .64 * Math.cos(latitude * 5)) + (flow - .5) * 1.3 + (eddy - .5) * .24;
      wind[index * 2 + 1] = ((flow - .5) * 1.6 + (convergence - .5) * .34) * horizontal;
      if (ocean) {
        // Break the tropical convergence zone and midlatitude fronts into curved, intermittent bands.
        const bend = (flow - .5) * .49 + (eddy - .5) * .062;
        const frontLatitude = latitude + bend * horizontal;
        const tropics = Math.exp(-((frontLatitude / .074) ** 2));
        const stormTrack = Math.exp(-(((Math.abs(frontLatitude) - .78) / .095) ** 2));
        const band = Math.max(.88 * tropics, stormTrack);
        const breaks = noise(x * 12, y * 5, z * 12, seed + 5);
        const continuity = clamp((breaks - .23) / .54);
        const cells = noise(x * 46, y * 67, z * 46, seed + 6);
        uplift[index] = clamp(.14 + band * (.08 + .73 * continuity ** 2) + .26 * eddy + .21 * turbulence + .26 * cells);
        frontSin[index] *= .30;
        frontCos[index] *= .30;
        wind[index * 2] = prevailing * (.15 - .46 * Math.cos(latitude * 4)) + (flow - .5) * .38;
        wind[index * 2 + 1] *= .30;
        const elevation = oceanElevation(x, y, z, planet.seed, variant);
        const sea = clamp(.5 - elevation * 32);
        moistureSource[index] = (.042 * sea - .023) * horizontal;
      }
      warmth[index] = 2 * horizontal - 1;
      vapor[index] = .41 + .28 * layer.coverage + (uplift[index] - .5) * .32;
    }
  }

  const visibleCondensate = ocean ? .024 : .012;

  return {
    step(tick) {
      const sin = Math.sin(tick * .075), cos = Math.cos(tick * .075);
      for (let row = 0; row < height; row++) {
        for (let column = 0; column < width; column++) {
          const index = row * width + column;
          const front = sin * frontCos[index] + cos * frontSin[index];
          const x = column - (wind[index * 2] + front * .42) * longitudeScale;
          const y = clamp(row - wind[index * 2 + 1] * latitudeScale, 0, height - 1);
          const x0 = Math.floor(x), y0 = Math.floor(y);
          const left = (x0 + width) % width;
          const right = (left + 1) % width;
          const top = y0 * width;
          const bottom = Math.min(y0 + 1, height - 1) * width;
          const dx = x - x0, dy = y - y0;
          const carriedVapor = mix(mix(vapor[top + left], vapor[top + right], dx), mix(vapor[bottom + left], vapor[bottom + right], dx), dy);
          const carriedWater = mix(mix(water[top + left], water[top + right], dx), mix(water[bottom + left], water[bottom + right], dx), dy);

          // Moist air cools in rising regions. Condensate evaporates in dry air and is lost to precipitation.
          const east = row * width + (column + 1) % width;
          const north = Math.min(row + 1, height - 1) * width + column;
          const windConvergence = (wind[index * 2] - wind[east * 2]) * longitudeScale
            + (wind[index * 2 + 1] - wind[north * 2 + 1]) * latitudeScale;
          const risingAir = (uplift[index] - .5) * .85 + .22 * front + 1.2 * windConvergence;
          const carriedWarmth = mix(mix(warmth[top + left], warmth[top + right], dx), mix(warmth[bottom + left], warmth[bottom + right], dx), dy);
          const supply = .38 + .27 * layer.coverage + .29 * (uplift[index] - .5) + .18 * front;
          const moisture = mix(carriedVapor, supply + moistureSource[index], .105);
          // Transport temperature anomalies with the air. Expansion cools rising parcels.
          const temperature = .90 * carriedWarmth - .86 * risingAir;
          const saturation = .55 * Math.exp(.068 * temperature);
          const condensation = .38 * Math.max(0, moisture - saturation);
          const evaporation = Math.min(carriedWater, .29 * Math.max(0, saturation - moisture));
          nextWarmth[index] = temperature + 1.8 * (condensation - evaporation);
          nextVapor[index] = moisture - condensation + evaporation;
          const precipitation = .14 * Math.max(0, carriedWater - .24);
          nextWater[index] = Math.max(0, (carriedWater - evaporation) * .963 + condensation - precipitation);
        }
      }
      [warmth, nextWarmth] = [nextWarmth, warmth];
      [vapor, nextVapor] = [nextVapor, vapor];
      [water, nextWater] = [nextWater, water];
    },
    write(data, offset, blend) {
      for (let index = 0; index < count; index++) {
        const condensate = mix(nextWater[index], water[index], blend);
        data[offset + index * 4] = Math.round(255 * (1 - Math.exp(-8 * Math.max(0, condensate - visibleCondensate))));
        data[offset + index * 4 + 1] = Math.round(255 * clamp(2.6 * condensate + .48 * uplift[index]));
      }
    },
  };
}

function auroraSimulation(seed: number, hydrogen: boolean, width = auroraWidth): LayerSimulation {
  const longitudeCount = auroraWidth;
  const count = longitudeCount * 2 * auroraCurtainCount;
  const speed = new Float32Array(count);
  const oval = new Float32Array(count);
  const structure = new Float32Array(count);
  let hardness = new Float32Array(count), nextHardness = new Float32Array(count);
  let displacement = new Float32Array(count), nextDisplacement = new Float32Array(count);
  let energy = new Float32Array(count), nextEnergy = new Float32Array(count);
  let diffuse = new Float32Array(count), nextDiffuse = new Float32Array(count);

  for (let row = 0; row < 2 * auroraCurtainCount; row++) {
    const rowSeed = seed + row * 4099;
    for (let column = 0; column < longitudeCount; column++) {
      const longitude = column * TAU / longitudeCount;
      const x = Math.cos(longitude), z = Math.sin(longitude);
      const index = row * longitudeCount + column;
      const meander = noise(x * 2.4, 0, z * 2.4, rowSeed) - .5;
      const folds = noise(x * 9, 0, z * 9, rowSeed + 1) - .5;
      oval[index] = 4.8 * meander + (hydrogen ? .65 : 1.25) * folds;
      structure[index] = .52 * noise(x * 19, 0, z * 19, rowSeed + 2)
        + .48 * noise(x * 53, 0, z * 53, rowSeed + 3);
    }
  }

  return {
    step(tick) {
      for (let row = 0; row < 2 * auroraCurtainCount; row++) {
        const pole = row % 2;
        const curtain = Math.floor(row / 2);
        const streamSeed = seed + curtain * 8191;
        const start = row * longitudeCount;
        const interval = 13 + curtain * 3;
        const event = Math.floor(tick / interval);
        const pulses = [event, event - 1, event - 2].map(id => {
          const age = (tick - id * interval) / (3 * interval);
          return {
            center: longitudeCount * (hash(id, 0, 0, streamSeed) + age * .035 + pole * .025 * Math.sin(id)),
            hardness: .2 + .75 * hash(id, 0, 5, streamSeed),
            width: longitudeCount * (.027 + hash(id, pole, 1, streamSeed) * .112) / (1 + .25 * curtain),
            strength: Math.sin(Math.PI * age) ** 2 * (.45 + .55 * hash(id, pole, 2, streamSeed)),
            direction: hash(id, pole, 3, streamSeed) - .5,
          };
        });
        for (let column = 0; column < longitudeCount; column++) {
          const index = start + column;
          const left = start + (column + longitudeCount - 1) % longitudeCount;
          const right = start + (column + 1) % longitudeCount;
          let input = 0, force = 0, hardInput = 0;
          for (const pulse of pulses) {
            const delta = column - pulse.center;
            const distance = (delta - longitudeCount * Math.round(delta / longitudeCount)) / pulse.width;
            const precipitation = pulse.strength * Math.exp(-distance * distance);
            input += precipitation;
            hardInput += precipitation * pulse.hardness;
            force += precipitation * (pulse.direction + .62 * Math.sin(distance * 3.7));
          }
          // Local particle inputs light new arcs and launch damped disturbances around the oval.
          const curvature = displacement[left] + displacement[right] - 2 * displacement[index];
          speed[index] = .87 * speed[index] + .48 * curvature - .06 * displacement[index] + .17 * force;
          nextDisplacement[index] = clamp(displacement[index] + speed[index], -1, 1);
          const upwind = pole === 0 ? left : right;
          nextHardness[index] = mix(hardness[index], hardInput / Math.max(.08, input), .16);
          nextEnergy[index] = clamp(.87 * mix(energy[index], energy[upwind], .34) + .22 * input);
          // The upper red glow persists after the brighter, shorter-lived arc fades.
          nextDiffuse[index] = mix(diffuse[index], nextEnergy[index], .07);
        }
      }
      [displacement, nextDisplacement] = [nextDisplacement, displacement];
      [energy, nextEnergy] = [nextEnergy, energy];
      [hardness, nextHardness] = [nextHardness, hardness];
      [diffuse, nextDiffuse] = [nextDiffuse, diffuse];
    },
    write(data, offset, blend) {
      for (let index = 0; index < count; index++) {
        const input = mix(nextEnergy[index], energy[index], blend);
        const bend = oval[index] + 1.8 * mix(nextDisplacement[index], displacement[index], blend);
        const activity = (hydrogen ? .21 : .055) + .86 * input;
        const detail = .24 + 1.45 * structure[index];
        const row = Math.floor(index / longitudeCount);
        const pixel = offset + (row * width + index % longitudeCount) * 4;
        data[pixel] = Math.round(255 * (.5 + .5 * bend / auroraLatitudeRange));
        data[pixel + 1] = Math.round(255 * clamp(mix(nextDiffuse[index], diffuse[index], blend)));
        data[pixel + 2] = Math.round(255 * clamp(activity * detail));
        data[pixel + 3] = Math.round(255 * mix(nextHardness[index], hardness[index], blend));
      }
      // Repeat the native aurora rows across a wider cloud atlas for seamless longitude filtering.
      if (width === longitudeCount) return;
      for (let row = 0; row < 2 * auroraCurtainCount; row++) {
        const start = offset + row * width * 4;
        const end = start + longitudeCount * 4;
        data.copyWithin(end, start, end);
      }
    },
  };
}

// Still previews sample the same three independently driven curtains at the initial epoch.
export function initialAuroraState(seed: number, hydrogen: boolean) {
  const model = auroraSimulation(seed, hydrogen);
  const data = new Uint8Array(auroraWidth * 2 * auroraCurtainCount * 4);
  for (let tick = 1 - historySteps; tick <= 0; tick++) model.step(tick);
  model.write(data, 0, 1);
  return data;
}

export function initialCloudState(layer: Extract<AtmosphereLayer, { kind: 'cloud' }>, seed: number, planet: PlanetAppearance) {
  const { width, height } = cloudGrid(planet);
  const model = cloudSimulation(layer, seed, planet, width, height);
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
  const grid = cloudGrid(planet);
  const width = layers.some(layer => layer.kind === 'cloud') ? grid.width : auroraWidth;
  let height = 0;
  const simulations = layers.map((layer, index) => {
    const row = height;
    height += layer.kind === 'cloud' ? grid.height : 2 * auroraCurtainCount;
    const layerSeed = planet.seed + (index + 1) * 31337;
    const create = () => layer.kind === 'cloud'
      ? cloudSimulation(layer, layerSeed, planet, width, grid.height)
      : auroraSimulation(layerSeed, layer.spectrum === 'hydrogen', width);
    const history = layer.kind === 'cloud' ? cloudHistorySteps : historySteps;
    return {
      create, model: create(), row, tick: -history, history, textureFrame: NaN,
      kind: layer.kind,
    };
  });

  const data = new Uint8Array(width * height * 4);
  return {
    data, width, height, cloudRows: grid.height,
    layerRows: simulations.map(simulation => simulation.row),
    advance(hours: number) {
      let changed = false;
      for (const simulation of simulations) {
        const textureFrame = atmosphereFrame(hours, simulation.kind);
        if (textureFrame === simulation.textureFrame) continue;
        const position = textureFrame / textureFramesPerStep;
        const whole = Math.floor(position);
        const target = whole + 1;
        // A newly opened system can start at an already-running simulation clock.
        if (target < simulation.tick || target - simulation.tick > simulation.history + 1) {
          simulation.model = simulation.create();
          simulation.tick = target - simulation.history;
        }
        while (simulation.tick < target) simulation.model.step(++simulation.tick);
        simulation.model.write(data, simulation.row * width * 4, position - whole);
        simulation.textureFrame = textureFrame;
        changed = true;
      }
      return changed;
    },
  };
}
