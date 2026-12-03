import type { AtmosphereOptics, Vec3 } from './space-scene';

// Rayleigh values are at 550 nm. Absorption uses the three representative wavelengths.
// Coefficients are in 10^-31 m² per molecule. Absorption is illustrative.
export const gases = {
  nitrogen: { name: '질소', formula: 'N₂', molarMass: 28.01, rayleigh: 5.1 },
  oxygen: { name: '산소', formula: 'O₂', molarMass: 32, rayleigh: 4.5 },
  argon: { name: '아르곤', formula: 'Ar', molarMass: 39.95, rayleigh: 4.6 },
  carbonDioxide: { name: '이산화탄소', formula: 'CO₂', molarMass: 44.01, rayleigh: 12.5 },
  hydrogen: { name: '수소', formula: 'H₂', molarMass: 2.016, rayleigh: .96 },
  helium: { name: '헬륨', formula: 'He', molarMass: 4.003, rayleigh: .071 },
  methane: { name: '메탄', formula: 'CH₄', molarMass: 16.04, rayleigh: 13, absorption: [18, 4.5, .55] },
  ammonia: { name: '암모니아', formula: 'NH₃', molarMass: 17.03, rayleigh: 13 },
  ozone: { name: '오존', formula: 'O₃', molarMass: 48, rayleigh: 6, absorption: [500, 2400, 500] },
} satisfies Record<string, { name: string; formula: string; molarMass: number; rayleigh: number; absorption?: Vec3 }>;

type Gas = keyof typeof gases;

export interface PlanetAtmosphere {
  pressureBar: number;
  composition: readonly { gas: Gas; percent: number }[];
  optics: Omit<AtmosphereOptics, 'molecules' | 'absorption'> & {
    molecularScaleHeight: number;
    absorptionScaleHeight?: number;
  };
}

export function atmosphereOptics(atmosphere: PlanetAtmosphere, gravity: number): AtmosphereOptics {
  let molarMass = 0;
  let rayleigh = 0;
  const absorption: [number, number, number] = [0, 0, 0];
  for (const { gas, percent } of atmosphere.composition) {
    const properties = gases[gas];
    const fraction = percent / 100;
    molarMass += properties.molarMass * fraction;
    rayleigh += properties.rayleigh * fraction;
    if ('absorption' in properties) {
      for (const channel of [0, 1, 2] as const) {
        absorption[channel] += properties.absorption[channel] * fraction;
      }
    }
  }
  const column = atmosphere.pressureBar * 1e5 / gravity / (molarMass * 1e-3) * 6.02214076e23 * 1e-31;
  const { molecularScaleHeight, absorptionScaleHeight, ...optics } = atmosphere.optics;
  return {
    ...optics,
    molecules: { scaleHeight: molecularScaleHeight, opticalDepth550: rayleigh * column },
    absorption: absorption.some(value => value > 0) ? {
      scaleHeight: absorptionScaleHeight ?? molecularScaleHeight,
      opticalDepth: absorption.map(value => value * column) as [number, number, number],
    } : undefined,
  };
}
