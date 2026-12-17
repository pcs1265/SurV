import type { AtmosphereLayer, PlanetAppearance } from './space-scene';
import { physicalSurfacePoint, surfaceLiquidLimits, surfaceFrostLimits } from './physical-terrain';
import { condensedSupply, localTemperature, substances } from './planet-formation';
import { mix, noise, TAU } from './spherical-noise';
import { clamp, cloudPhaseStep, diagnosticWind, advanceCloudWind, cloudCellOpacity, saturationMassFraction, latentHeatJkg } from './cloud-physics';
import { makeCloudTransport, updateCloudTransport, transportCloudFields } from './cloud-transport';

type Layer = Extract<AtmosphereLayer, { kind: 'cloud' }>;
export const cloudStepSeconds = 1125; // .05 simulation tick / .16 playback scale, hours -> seconds

// One reduced atmospheric field for every condensate. The local momentum
// equation evolves from pressure gradients, rotation and drag; seeded thermal
// perturbations are continuous on the sphere, not morphology templates.
export function createCloudField(layer: Layer, seed: number, planet: PlanetAppearance, width: number, height: number) {
  const p = layer.physics;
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
  const surfaceCoupling = clamp(p.surfaceCoupling);
  const exposed = surfaceCoupling > 0 && physical;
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
        heightField[i] = Math.max(0, point.elevation) * 5000 * physical.reliefScale * surfaceCoupling;
        const liquid = point.species === p.species ? point.liquid : 0;
        const frost = point.temperature < (frostLimits?.[p.species] ?? 0) ? condensedSupply(physical, p.species) : 0;
        const surfaceSaturation = saturationMassFraction(p.species, point.temperature, physical.pressureBar, p.meanMolarMass);
        reservoir = surfaceCoupling * clamp((liquid + .35 * frost) * surfaceSaturation / qScale, 0, 2);
      }
      source[i] = .65 + .35 * clamp(.5 + large) + .45 * reservoir;
      vapor[i] = source[i];
      heat[i] = forcing[i];
    }
  }
  const windInterval = 4;
  const rowGradient = new Float64Array(height), columnGradient = new Float64Array(height), latitudeSin = new Float64Array(height);
  for (let row = 0; row < height; row++) {
    const latitude = row * dlat - Math.PI / 2;
    rowGradient[row] = 1 / ((row === 0 || row === height - 1 ? 1 : 2) * radius * dlat);
    columnGradient[row] = 1 / (2 * radius * Math.max(.04, Math.cos(latitude)) * dlon);
    latitudeSin[row] = Math.sin(latitude);
  }
  function evolveWind(initial: boolean) {
    for (let row = 0; row < height; row++) {
      const dx = columnGradient[row], dy = rowGradient[row], y = latitudeSin[row];
      for (let col = 0; col < width; col++) {
        const i = row * width + col, left = row * width + (col + width - 1) % width, right = row * width + (col + 1) % width;
        const down = Math.max(0, row - 1) * width + col, up = Math.min(height - 1, row + 1) * width + col;
        const gradient = gasConstant * .8;
        // Background thermal thickness plus transported sensible/latent heat.
        // A bounded anomaly prevents a numerical cell from driving supersonic flow.
        const ax = -gradient * dx * (.68 * (forcing[right] - forcing[left]) + .32 * (heat[right] - heat[left]));
        const ay = -gradient * dy * (.68 * (forcing[up] - forcing[down]) + .32 * (heat[up] - heat[down]));
        // Texture row increases towards the south. Convert row velocity to
        // north-positive geographic velocity for the Coriolis equation.
        const [u, v] = initial ? diagnosticWind(ax, -ay, -y, p.rotationHours, drag, sound * .22)
          : advanceCloudWind(east[i], -north[i], ax, -ay, -y, p.rotationHours, drag, windInterval * cloudStepSeconds, sound * .22);
        east[i] = row === 0 || row === height - 1 ? 0 : u;
        north[i] = row === 0 || row === height - 1 ? 0 : -v;
        const slope = east[i] * (heightField[right] - heightField[left]) * dx + north[i] * (heightField[up] - heightField[down]) * dy;
        uplift[i] = clamp(slope * cloudStepSeconds * p.gravity / p.heatCapacity, -meanT * .03, meanT * .03);
      }
    }
  }
  evolveWind(true);
  const transport = makeCloudTransport(width, height, east, north, radius, cloudStepSeconds);
  let windAge = 0;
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
  const freezing = substances[p.species].triple;
  const solidLatent = latentHeatJkg(p.species, freezing - 1) * qScale / p.heatCapacity;
  const liquidLatent = latentHeatJkg(p.species, freezing + 1) * qScale / p.heatCapacity;
  const opticalScale = Math.max(.05, p.opticalDepth) / Math.max(.025, p.condensedMassFraction / qScale * .15);
  const opacity = Math.max(1e-5, layer.opacity);
  // Mean optical depth does not imply 100% subgrid cloud coverage.
  // An unresolved condensate-scale prior varies with expected layer excess.
  const subgridScale = .035 + .18 * p.condensedMassFraction / qScale;
  const initialMass = vapor.reduce((sum, value, i) => sum + value * transport.area[i], 0);
  let suppliedMass = 0, precipitatedMass = 0;
  return {
    // Area-weighted normalized column mass. The same normalization applies
    // to the explicit open-boundary exchange and precipitation diagnostics.
    massBudget() {
      const airborne = vapor.reduce((sum, value, i) => sum + (value + cloud[i]) * transport.area[i], 0);
      return { initialMass, suppliedMass, precipitatedMass, airborne, residual: initialMass + suppliedMass - precipitatedMass - airborne };
    },
    step(tick: number) {
      if (++windAge >= windInterval) {
        evolveWind(false);
        updateCloudTransport(transport, east, north, cloudStepSeconds);
        windAge = 0;
      }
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
        const advectedCloud = Math.max(0, nextCloud[i]);
        const absoluteTemperature = meanT + temperature;
        const result = cloudPhaseStep(mixed, advectedCloud, sat(absoluteTemperature), phaseRate, phaseRate, fallout);
        const area = transport.area[i];
        suppliedMass += (mixed - nextVapor[i] + advectedCloud - nextCloud[i]) * area;
        precipitatedMass += result.precipitation * area;
        nextVapor[i] = result.vapor;
        nextCloud[i] = result.condensed;
        const latent = absoluteTemperature < freezing ? solidLatent : liquidLatent;
        nextHeat[i] = clamp(temperature + latent * result.transfer, -meanT * .45, meanT * .45);
      }
      [vapor, nextVapor] = [nextVapor, vapor]; [cloud, nextCloud] = [nextCloud, cloud]; [heat, nextHeat] = [nextHeat, heat];
    },
    write(data: Uint8Array, offset: number, blend: number) {
      for (let i = 0; i < count; i++) {
        const amount = mix(nextCloud[i], cloud[i], blend);
        data[offset + 4 * i] = Math.round(255 * clamp(cloudCellOpacity(amount, opticalScale, subgridScale) / opacity));
        data[offset + 4 * i + 1] = Math.round(255 * clamp(.18 + .55 * (1 - Math.exp(-amount * 3)) + .18 * Math.max(0, uplift[i]) / Math.max(1, meanT * .03)));
        data[offset + 4 * i + 2] = 0; data[offset + 4 * i + 3] = 0;
      }
    },
  };
}
