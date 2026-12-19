import { substances, type PhysicalSurface } from './planet-formation';
import type { PlanetAtmosphere } from './atmosphere';
import type { AtmosphereLayer, AtmosphereOptics, Vec3 } from './space-scene';
import { gases } from './atmosphere';
import { clamp, gasThermodynamics, latentHeatJkg, moistLapse, particleOptics, saturationMassFraction, verticalProfile, liftedCloudColumn } from './cloud-physics';

// Estimate the unresolved deck material from the fraction of incident
// light intercepted by each condensate. Gas absorption belongs to the
// light path and must not be baked into the material a second time.
export function deckReflectance(layers: readonly AtmosphereLayer[]): Vec3 {
  const sum: [number, number, number] = [0, 0, 0];
  let total = 0;
  for (const layer of layers) {
    if (layer.kind !== 'cloud') continue;
    const weight = layer.coverage * layer.opacity;
    total += weight;
    for (let c = 0; c < 3; c++) sum[c] += weight * layer.color[c];
  }
  return total > 0 ? [sum[0] / total, sum[1] / total, sum[2] / total] : [1, 1, 1];
}

// Material identity is chemical, not a morphology or circulation preset.
const condensables = [
  { gas: 'water', color: [.94, .96, 1] },
  { gas: 'ammonia', color: [.98, .88, .75] },
  { gas: 'methane', color: [.69, .86, .96] },
  { gas: 'carbonDioxide', color: [.91, .83, .98] },
] as const;
type Condensable = typeof condensables[number];
export type CloudLayer = Extract<AtmosphereLayer, { kind: 'cloud' }> & {
  condensate: Condensable['gas'];
  phase: 'droplets' | 'ice' | 'mixed';
  physics: Extract<AtmosphereLayer, { kind: 'cloud' }>['physics'];
};
export interface CloudEnvironment { radiusKm: number; gravity: number; rotationHours: number; envelopeFraction?: number; physical?: PhysicalSurface; }

export function condensateClouds(atmosphere: PlanetAtmosphere, temperatureC: number, optics: AtmosphereOptics, environment: CloudEnvironment): CloudLayer[] {
  const { pressureBar, composition } = atmosphere;
  const { gravity, radiusKm, rotationHours, physical } = environment;
  const surfaceCoupling = physical && !physical.body.buried ? physical.body.transmission : 0;
  const scaleHeight = optics.molecules.scaleHeight;
  if (!(pressureBar > 0 && scaleHeight > 0 && gravity > 0 && radiusKm > 0 && rotationHours > 0) || !Number.isFinite(temperatureC)) return [];
  const referenceTemperature = Math.max(1, temperatureC + 273.15);
  const thermo = gasThermodynamics(composition);
  if (!(thermo.molarMass > 0 && thermo.cp > 0)) return [];
  const layers: CloudLayer[] = [];
  const ceiling = Math.min(12, optics.height / scaleHeight);
  for (const { gas, color } of condensables) {
    const moleFraction = (composition.find(entry => entry.gas === gas)?.percent ?? 0) / 100;
    const vapor = clamp(moleFraction * gases[gas].molarMass / thermo.molarMass);
    if (!(vapor > 0)) continue;
    const groundSaturation = saturationMassFraction(gas, referenceTemperature, pressureBar, thermo.molarMass);
    const lapse = moistLapse(thermo.kappa, referenceTemperature, thermo.gasConstant, thermo.cp, gas,
      vapor, vapor / Math.max(1e-15, groundSaturation));
    const profile = (height: number) => verticalProfile(referenceTemperature, pressureBar, lapse, height);
    const column=liftedCloudColumn(gas,referenceTemperature,pressureBar,thermo.molarMass,gravity,
      scaleHeight*radiusKm*1000,lapse,vapor,ceiling);
    if(!column)continue;
    const altitude=Math.max(.02,column.base)*scaleHeight;
    const thickness=Math.min(optics.height-altitude,column.top*scaleHeight-altitude);
    if(!(thickness>0))continue;
    const representative={temperature:column.temperature,pressure:column.pressure};
    const excess=column.condensed;
    const particles=particleOptics(gas,representative.temperature,representative.pressure,thermo.molarMass,gravity,
      Math.max(1e-12,excess*.035),thickness*radiusKm*1000);
    particles.opticalDepth=column.opticalDepth;
    const baseTemperature = profile(altitude / scaleHeight).temperature;
    const topTemperature = profile((altitude + thickness) / scaleHeight).temperature;
    const phase = baseTemperature < substances[gas].triple ? 'ice' : topTemperature < substances[gas].triple ? 'mixed' : 'droplets';
    const thermalContrastK = physical?.temperatureContrast ?? referenceTemperature * .18;
    layers.push({
      kind: 'cloud', altitude, thickness, color, condensate: gas, phase,
      coverage: clamp(.10 + .50 * excess / Math.max(1e-15, vapor)),
      opacity: clamp(1 - Math.exp(-particles.opticalDepth), 0, .96),
      physics: {
        species: gas, temperatureK: representative.temperature, pressureBar: representative.pressure,
        boundaryTemperatureK: referenceTemperature, boundaryPressureBar: pressureBar,
        vaporMassFraction: vapor, condensedMassFraction: excess,
        meanMolarMass: thermo.molarMass, heatCapacity: thermo.cp, gravity, radiusKm, rotationHours,
        scaleHeightM: scaleHeight * radiusKm * 1000, latentHeat: latentHeatJkg(gas, representative.temperature),
        thermalContrastK, surfaceCoupling, ...particles,
      },
    });
  }
  return layers.filter(layer => layer.opacity > 1e-5).sort((a, b) => b.opacity - a.opacity);
}
