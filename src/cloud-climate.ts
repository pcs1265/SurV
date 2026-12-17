import { substances, type PhysicalSurface } from './planet-formation';
import type { PlanetAtmosphere } from './atmosphere';
import type { AtmosphereLayer, AtmosphereOptics } from './space-scene';
import { gases } from './atmosphere';
import { clamp, gasThermodynamics, latentHeatJkg, moistLapse, particleOptics, saturationMassFraction, verticalProfile } from './cloud-physics';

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
  // The physical solid/photosphere transition is already specified by the
  // formation model. Smoothly attenuate access through a retained envelope.
  const surfaceCoupling = physical ? (1 - clamp((environment.envelopeFraction ?? 0) / .12)) ** 2 : 0;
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
    let base = -1, top = 0, peak = 0, peakHeight = 0;
    // A well-mixed lifted parcel condenses wherever q exceeds q_sat(T,p).
    for (let height = 0; height <= ceiling; height += .025) {
      const { pressure, temperature } = profile(height);
      const condensed = Math.max(0, vapor - saturationMassFraction(gas, temperature, pressure, thermo.molarMass));
      if (condensed > 1e-10) {
        if (base < 0) base = height;
        top = height;
        if (condensed > peak) { peak = condensed; peakHeight = height; }
      } else if (base >= 0) break;
    }
    if (base < 0 || top <= base || peak <= 1e-10) continue;
    const altitude = Math.max(.02, base) * scaleHeight;
    const thickness = Math.min(optics.height - altitude, 2.5 * scaleHeight, (top - base) * scaleHeight);
    if (!(thickness > 0)) continue;
    // Use a representative level within the renderable shell, not a peak above it.
    const height = Math.min(peakHeight, (altitude + thickness * .65) / scaleHeight);
    const representative = profile(Math.max(altitude / scaleHeight, height));
    const excess = Math.max(0, vapor - saturationMassFraction(gas, representative.temperature, representative.pressure, thermo.molarMass));
    const particles = particleOptics(gas, representative.temperature, representative.pressure, thermo.molarMass, gravity,
      Math.max(1e-12, excess * .035), thickness * radiusKm * 1000);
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
        vaporMassFraction: vapor, condensedMassFraction: excess,
        meanMolarMass: thermo.molarMass, heatCapacity: thermo.cp, gravity, radiusKm, rotationHours,
        scaleHeightM: scaleHeight * radiusKm * 1000, latentHeat: latentHeatJkg(gas, representative.temperature),
        thermalContrastK, surfaceCoupling, ...particles,
      },
    });
  }
  return layers.filter(layer => layer.opacity > 1e-5).sort((a, b) => b.opacity - a.opacity);
}
