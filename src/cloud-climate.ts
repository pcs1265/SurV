import type { PhysicalSurface } from './planet-formation';
import type { PlanetAtmosphere } from './atmosphere';
import type { AtmosphereLayer, AtmosphereOptics, Terrain } from './space-scene';

// Triple points and approximate molar latent heats (kJ/mol), from NIST Chemistry WebBook.
// Linear RGB tints help distinguish the condensates in the rendered atmosphere.
const condensables = [
  { gas: 'water', kelvin: 273.16, bar: .0061166, solidHeat: 51.1, liquidHeat: 44.9, critical: 647.1, color: [.94, .96, 1] },
  { gas: 'ammonia', kelvin: 194.95, bar: .06060, solidHeat: 31.2, liquidHeat: 23.5, critical: 405.4, color: [.98, .88, .75] },
  { gas: 'methane', kelvin: 90.69, bar: .1169, solidHeat: 9.7, liquidHeat: 8.5, critical: 190.6, color: [.69, .86, .96] },
  { gas: 'carbonDioxide', kelvin: 216.59, bar: 5.185, solidHeat: 26.1, liquidHeat: 16.7, critical: 304.13, color: [.91, .83, .98] },
] as const;

type Condensable = typeof condensables[number];
type CloudLayer = Extract<AtmosphereLayer, { kind: 'cloud' }> & {
  condensate: Condensable['gas'];
  phase: 'droplets' | 'ice' | 'mixed';
};

function saturationPressure(species: Condensable, kelvin: number) {
  if (kelvin >= species.critical) return Infinity;
  const heat = kelvin < species.kelvin ? species.solidHeat : species.liquidHeat;
  return species.bar * Math.exp(heat / .008314 * (1 / species.kelvin - 1 / kelvin));
}

export function condensateClouds(atmosphere: PlanetAtmosphere, temperatureC: number, terrain: Terrain, optics: AtmosphereOptics, physical?: PhysicalSurface): CloudLayer[] {
  const { pressureBar, composition } = atmosphere;
  const scaleHeight = optics.molecules.scaleHeight;
  if (!(pressureBar > 0) || !Number.isFinite(temperatureC)) return [];
  const referenceTemperature = Math.max(1, temperatureC + 273.15);
  const hydrogenRich = (composition.find(({ gas }) => gas === 'hydrogen')?.percent ?? 0) > 50;
  const circulation = hydrogenRich ? 'jets' : terrain === 'ocean' ? 'fronts' : 'sheets';
  // The catalog supplies one reference temperature. Use a cooling lower atmosphere
  // and an isothermal upper atmosphere to estimate where each vapor first condenses.
  const lapseRate = hydrogenRich ? .26 : circulation === 'fronts' ? .23 : .19;
  const profile = (height: number) => ({
    pressure: pressureBar * Math.exp(-height),
    temperature: referenceTemperature * Math.max(.58, 1 - lapseRate * height),
  });
  const ceiling = Math.min(12, optics.height / scaleHeight);
  const layers: CloudLayer[] = [];
  for (const species of condensables) {
    // Water vapor is variable over the ocean. Other supplies come from the listed gas fractions.
    const fraction = species.gas === 'water' && !physical
      ? terrain === 'ocean' ? Math.min(.12, .74 * saturationPressure(species, referenceTemperature) / pressureBar) : 0
      : (composition.find(({ gas }) => gas === species.gas)?.percent ?? 0) / 100;
    if (!(fraction > 0)) continue;

    let base = -1, peakCondensateBar = 0, top = 0;
    for (let height = 0; height <= ceiling; height += .025) {
      const { pressure, temperature } = profile(height);
      const condensedBar = pressure * fraction - saturationPressure(species, temperature);
      if (condensedBar > 0) {
        if (base < 0) base = height;
        top = height;
        peakCondensateBar = Math.max(peakCondensateBar, condensedBar);
      } else if (base >= 0) {
        break;
      }
    }
    if (peakCondensateBar < 1e-7 || top <= base) continue;

    const altitude = Math.max(.02, base) * scaleHeight;
    const thickness = Math.min(optics.height - altitude, 2.5 * scaleHeight, (top - base) * scaleHeight);
    if (thickness <= 0) continue;
    // Optical coefficients are illustrative. Partial pressure only scales the available condensate.
    const strength = Math.min(1, Math.log1p(peakCondensateBar * 5000) / 4);
    const baseTemperature = profile(altitude / scaleHeight).temperature;
    const topTemperature = profile((altitude + thickness) / scaleHeight).temperature;
    const phase = baseTemperature < species.kelvin ? 'ice' : topTemperature < species.kelvin ? 'mixed' : 'droplets';
    layers.push({
      kind: 'cloud', circulation: physical && !hydrogenRich ? physical.liquids.includes(species.gas) ? 'fronts' : 'sheets' : circulation, altitude, thickness, color: species.color,
      condensate: species.gas, phase,
      coverage: hydrogenRich ? .47 + .35 * strength : .22 + .36 * strength,
      opacity: hydrogenRich ? .15 + .26 * strength : .12 + .66 * strength,
    });
  }
  return layers.sort((a, b) => b.opacity - a.opacity);
}
