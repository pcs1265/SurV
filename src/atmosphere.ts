import type { AtmosphereLayer, AtmosphereOptics, Vec3 } from './space-scene';

// Rayleigh values are at 550 nm. Absorption uses the three representative wavelengths.
// Coefficients are in 10^-31 m² per molecule. Absorption is illustrative.
export const gases = {
  water: { name: '수증기', formula: 'H₂O', molarMass: 18.015, rayleigh: 3.6 },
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
  optics: {
    aerosols: Omit<AtmosphereOptics['aerosols'], 'scaleHeight'> & { scaleHeightRatio: number };
    absorptionScaleHeightRatio?: number;
    // Zenith radiance relative to an Earth-sunlit white Lambertian surface.
    airglow?: { altitudeKm: number; widthKm: number; zenithRadiance: Vec3 };
    layers?: readonly (Omit<Extract<AtmosphereLayer, { kind: 'aurora' }>, 'altitude' | 'thickness'> & {
      altitudeKm: number; thicknessKm: number;
    })[];
  };
}

export function atmosphereOptics(atmosphere: PlanetAtmosphere, gravity: number, temperatureC: number, radiusKm: number): AtmosphereOptics {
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
  // Isothermal hydrostatic reference: H = RT/(Mg).
  const scaleHeight = 8.314462618 * Math.max(1, temperatureC + 273.15)
    / (molarMass * 1e-3 * Math.max(1e-6, gravity)) / (radiusKm * 1000);
  const { aerosols, absorptionScaleHeightRatio = 1, airglow, layers } = atmosphere.optics;
  const { scaleHeightRatio, ...aerosolOptics } = aerosols;
  const aerosolHeight = scaleHeight * scaleHeightRatio;
  const absorptionHeight = scaleHeight * absorptionScaleHeightRatio;
  const glow = airglow ? {
    altitude: airglow.altitudeKm / radiusKm, width: airglow.widthKm / radiusKm,
    emission: airglow.zenithRadiance.map(value => value / (Math.sqrt(Math.PI) * airglow.widthKm / radiusKm)) as [number, number, number],
  } : undefined;
  const emissionLayers = layers?.map(({ altitudeKm, thicknessKm, ...layer }) => ({
    ...layer, altitude: altitudeKm / radiusKm, thickness: thicknessKm / radiusKm,
  }));
  const height = Math.max(12 * Math.max(scaleHeight, aerosolHeight, absorptionHeight),
    glow ? glow.altitude + 4 * glow.width : 0,
    ...(emissionLayers ?? []).map(layer => layer.altitude + layer.thickness));
  return {
    height,
    molecules: { scaleHeight, opticalDepth550: rayleigh * column },
    aerosols: { ...aerosolOptics, scaleHeight: aerosolHeight },
    absorption: absorption.some(value => value > 0) ? {
      scaleHeight: absorptionHeight,
      opticalDepth: absorption.map(value => value * column) as [number, number, number],
    } : undefined,
    airglow: glow,
    layers: emissionLayers,
  };
}

const heatCapacity = { hydrogen: 28.84, helium: 20.79, nitrogen: 29.12, oxygen: 29.38,
  argon: 20.79, water: 33.58, methane: 35.69, ammonia: 35.06, carbonDioxide: 37.14, ozone: 39.2 } as const;

export function gasThermodynamics(composition: PlanetAtmosphere['composition']) {
  const R = 8.314462618;
  let molarMass = 0, cpMolar = 0;
  for (const { gas, percent } of composition) {
    molarMass += gases[gas].molarMass * percent / 100;
    cpMolar += heatCapacity[gas] * percent / 100;
  }
  const gasConstant = R / Math.max(.001, molarMass / 1000);
  const cp = cpMolar / Math.max(.001, molarMass / 1000);
  return { molarMass, gasConstant, cp, kappa: Math.min(.40, Math.max(.10, R / Math.max(R, cpMolar))) };
}
