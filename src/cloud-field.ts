import type { AtmosphereLayer, PlanetAppearance } from './space-scene';
import { physicalSurfacePoint, surfaceLiquidLimits, surfaceFrostLimits, physicalElevation } from './physical-terrain';
import { condensedSupply, localTemperature } from './planet-formation';
import { hash, mix, noise, TAU } from './spherical-noise';
import { clamp, cloudPhaseStep, diagnosticWind, saturationMassFraction, type CloudPhysics } from './cloud-physics';
import { makeCloudTransport, transportCloudFields } from './cloud-transport';

type Layer = Extract<AtmosphereLayer, { kind: 'cloud' }>;
export const cloudStepSeconds = 1125; // .05 simulation tick / .16 playback scale, hours -> seconds

// Compatibility for explicitly authored render fixtures without atmospheric
// metadata. It is a single neutral physical reference, never a terrain mode.
function referencePhysics(layer: Layer): CloudPhysics {
  return {
    species: layer.condensate ?? 'water', temperatureK: 270, pressureBar: .65,
    vaporMassFraction: .008, condensedMassFraction: .004, meanMolarMass: 29, heatCapacity: 1004,
    gravity: 9.8, radiusKm: 6371, rotationHours: 24, scaleHeightM: 8000,
    latentHeat: 2.5e6, particleRadiusM: 10e-6, particleDensity: 1000,
    settlingMps: .012, opticalDepth: 8, thermalContrastK: 45,
  };
}

// One reduced atmospheric field for every condensate. Winds are diagnostic
// rather than a time-integrated momentum equation. Seeded thermal perturbations
// are continuous on the sphere; no bands, fronts, sheets or storm templates.
export function createCloudField(layer: Layer, seed: number, planet: PlanetAppearance, width: number, height: number) {
  const p = layer.physics ?? referencePhysics(layer);
  const count = width * height, radius = p.radiusKm * 1000;
  const meanT = p.temperatureK, qScale = Math.max(1e-12, p.vaporMassFraction);
  const gasConstant = 8314.462618 / Math.max(1, p.meanMolarMass);
  const sound = Math.sqrt(1.4 * gasConstant * meanT);
  const thermalContrast = clamp(p.thermalContrastK * .25, 1, meanT * .25);
  const pressureMix = p.pressureBar / (p.pressureBar + .3);
  // Rhines length estimates the scale at which rotation organizes turbulence.
  // It controls a continuous correlation length, not the number of painted bands.
  const omega = TAU / (p.rotationHours * 3600);
  const characteristicSpeed = clamp(Math.sqrt(gasConstant * thermalContrast) * .17, 1, sound * .25);
  const rhines = Math.sqrt(characteristicSpeed * radius / Math.max(1e-12, 2 * omega));
  const spatialScale = clamp(radius / rhines, 1.8, 18);
  const drag = 1 / (3600 * (3 + 30 * pressureMix));
  const forcing = new Float64Array(count), heightField = new Float64Array(count);
  const source = new Float64Array(count), perturbation = new Float64Array(count), phase = new Float64Array(count);
  const east = new Float64Array(count), north = new Float64Array(count), uplift = new Float64Array(count);
  let vapor = new Float64Array(count), nextVapor = new Float64Array(count);
  let cloud = new Float64Array(count), nextCloud = new Float64Array(count);
  let heat = new Float64Array(count), nextHeat = new Float64Array(count);
  const physical = planet.physical;
  const liquidLimits = physical ? surfaceLiquidLimits(physical) : [];
  const frostLimits = physical ? surfaceFrostLimits(physical) : undefined;
  // A gaseous photosphere has no surface reservoir; its vapor is supplied
  // by the reference column, as is a dry land atmosphere.
  const exposed = planet.terrain !== 'gas' && physical;
  const dlon = TAU / width, dlat = Math.PI / (height - 1);
  for (let row = 0; row < height; row++) {
    const latitude = row * dlat - Math.PI / 2, y = Math.sin(latitude), ring = Math.cos(latitude);
    for (let col = 0; col < width; col++) {
      const angle = col * dlon, x = ring * Math.cos(angle), z = ring * Math.sin(angle), i = row * width + col;
      const large = noise(x * spatialScale, y * spatialScale, z * spatialScale, planet.seed + 519) - .5;
      const small = noise(x * spatialScale * 3.1, y * spatialScale * 3.1, z * spatialScale * 3.1, planet.seed + 723) - .5;
      const annual = physical ? localTemperature(physical, y, 0) - physical.meanTemperatureK : (1 / 3 - y * y) * thermalContrast;
      forcing[i] = clamp(annual * .32 + thermalContrast * (.9 * large + .25 * small), -meanT * .35, meanT * .35);
      perturbation[i] = thermalContrast * (.08 + .22 * Math.abs(small));
      phase[i] = TAU * noise(x * 2.3, y * 2.3, z * 2.3, seed + 17);
      let reservoir = 0;
      if (exposed && physical) {
        const point = physicalSurfacePoint(physical, planet.seed, x, y, z, undefined, liquidLimits);
        heightField[i] = Math.max(0, point.elevation) * 5000 * physical.reliefScale;
        const liquid = point.species === p.species ? point.liquid : 0;
        const frost = point.temperature < (frostLimits?.[p.species] ?? 0) ? condensedSupply(physical, p.species) : 0;
        const surfaceSaturation = saturationMassFraction(p.species, point.temperature, physical.pressureBar, p.meanMolarMass);
        reservoir = clamp((liquid + .35 * frost) * surfaceSaturation / qScale, 0, 2);
      }
      source[i] = .65 + .35 * clamp(.5 + large) + .45 * reservoir;
      vapor[i] = source[i];
      heat[i] = forcing[i];
    }
  }
  for (let row = 0; row < height; row++) {
    const latitude = row * dlat - Math.PI / 2, ring = Math.max(.04, Math.cos(latitude)), y = Math.sin(latitude);
    for (let col = 0; col < width; col++) {
      const i = row * width + col, left = row * width + (col + width - 1) % width, right = row * width + (col + 1) % width;
      const down = Math.max(0, row - 1) * width + col, up = Math.min(height - 1, row + 1) * width + col;
      const dx = 2 * radius * ring * dlon, dy = (row === 0 || row === height - 1 ? 1 : 2) * radius * dlat;
      const pressureGradient = gasConstant * .8;
      const [u, v] = diagnosticWind(-pressureGradient * (forcing[right] - forcing[left]) / dx,
        -pressureGradient * (forcing[up] - forcing[down]) / dy, y, p.rotationHours, drag, sound * .22);
      east[i] = row === 0 || row === height - 1 ? 0 : u;
      north[i] = row === 0 || row === height - 1 ? 0 : v;
      const slope = u * (heightField[right] - heightField[left]) / dx + v * (heightField[up] - heightField[down]) / dy;
      uplift[i] = clamp(slope * cloudStepSeconds * p.gravity / p.heatCapacity, -meanT * .03, meanT * .03);
    }
  }
  const transport = makeCloudTransport(width, height, east, north, radius, cloudStepSeconds);
  // Saturation is tabulated in physical Kelvin for a fixed reference layer.
  const minT = Math.max(1, meanT * .45), maxT = meanT * 1.55, table = new Float64Array(512);
  for (let i = 0; i < table.length; i++)
    table[i] = saturationMassFraction(p.species, mix(minT, maxT, i / (table.length - 1)), p.pressureBar, p.meanMolarMass) / qScale;
  const sat = (temperature: number) => {
    const at = clamp((temperature - minT) / (maxT - minT)) * (table.length - 1), i = Math.floor(at);
    return mix(table[i], table[Math.min(i + 1, table.length - 1)], at - i);
  };
  const phaseRate = 1 - Math.exp(-cloudStepSeconds / 1200);
  const fallout = clamp(1 - Math.exp(-p.settlingMps * cloudStepSeconds / Math.max(1, (layer.thickness ?? .012) * radius)), 0, .5);
  const latent = p.latentHeat * qScale / p.heatCapacity;
  const opticalScale = Math.max(.05, p.opticalDepth) / Math.max(.025, p.condensedMassFraction / qScale * .15);
  const opacity = Math.max(1e-5, layer.opacity);
  return {
    step(tick: number) {
      transportCloudFields(transport, vapor, cloud, heat, nextVapor, nextCloud, nextHeat);
      for (let i = 0; i < count; i++) {
        // Convergent horizontal column flux promotes ascent and adiabatic cooling.
        // Radiative relaxation and a bounded time-dependent thermal disturbance
        // supply unresolved heating; no morphology switch exists.
        const convergence = clamp(transport.received[i] - 1, -.35, .35);
        const disturbance = perturbation[i] * Math.sin(tick * .041 + phase[i]);
        const carriedHeat = nextHeat[i] / Math.max(.15, transport.received[i]);
        const temperature = clamp(mix(carriedHeat, forcing[i] + disturbance, .10) - uplift[i]
          - meanT * .055 * convergence, -meanT * .45, meanT * .45);
        const mixed = mix(Math.max(0, nextVapor[i]), source[i], .055);
        const result = cloudPhaseStep(mixed, Math.max(0, nextCloud[i]), sat(meanT + temperature), phaseRate, phaseRate, fallout);
        nextVapor[i] = result.vapor;
        nextCloud[i] = result.condensed;
        nextHeat[i] = clamp(temperature + latent * result.transfer, -meanT * .45, meanT * .45);
      }
      [vapor, nextVapor] = [nextVapor, vapor]; [cloud, nextCloud] = [nextCloud, cloud]; [heat, nextHeat] = [nextHeat, heat];
    },
    write(data: Uint8Array, offset: number, blend: number) {
      for (let i = 0; i < count; i++) {
        const amount = mix(nextCloud[i], cloud[i], blend);
        const tau = Math.max(0, amount * opticalScale);
        data[offset + 4 * i] = Math.round(255 * clamp((1 - Math.exp(-tau)) / opacity));
        data[offset + 4 * i + 1] = Math.round(255 * clamp(.18 + .55 * (1 - Math.exp(-amount * 3)) + .18 * Math.max(0, uplift[i]) / Math.max(1, meanT * .03)));
        data[offset + 4 * i + 2] = 0; data[offset + 4 * i + 3] = 0;
      }
    },
  };
}
