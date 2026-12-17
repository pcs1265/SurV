import type { PlanetAppearance } from './space-scene';
import { physicalSurfaceModel, characterizeSurface, substances, type PlanetBulk } from './planet-formation';
import { meanOrbitalFlux } from './planet-insolation';
import type { CelestialRotation } from './celestial-rotation';
import { auroralOptics, stellarWind, addWind, maximumWind, type WindFlux } from './space-weather';
import { atmosphereOptics, type PlanetAtmosphere } from './atmosphere';
import { condensateClouds } from './cloud-climate';
import { auInSceneUnits, planetPosition, star, earthGravityParameter, standardGravity, stellarLuminosity, type Orbit } from './stellar-system';

export interface Planet {
  bulk?: import('./planet-formation').PlanetBulk;
  volatileBudget?: import('./planet-formation').VolatileBudget;
  surfaceSurvey?: import('./physical-terrain').SurfaceSurvey;
  climateEnergy?: import('./planet-energy').ClimateEnergy;
  id: string;
  name: string;
  code: string;
  type: string;
  appearance: Omit<PlanetAppearance, 'atmosphere'>;
  description: string;
  temperatureC: number;
  massEarth: number;
  fieldMicrotesla?: number;
  windAtEpoch?: WindFlux & { maximum: number };
  radiusKm: number;
  bondAlbedo: number;
  spin: CelestialRotation;
  orbit: Orbit;
  orbitCenter?: 'primary';
  atmosphere: PlanetAtmosphere;
  resources: string[];
}

// Known Orion measurements are authored observations, not templates for generation.
// Their renderer inputs and classification use the same physical surface model.
type Observation = Omit<Planet, 'appearance' | 'type' | 'bulk'> & { seed: number; interior: Omit<PlanetBulk, 'massEarth' | 'radiusKm'>; biosphere?: number };
function observedPlanet({ seed, interior, biosphere, ...observed }: Observation): Planet {
  const bulk = { ...interior, massEarth: observed.massEarth, radiusKm: observed.radiusKm };
  const physical = physicalSurfaceModel(bulk, observed.temperatureC + 273.15, observed.atmosphere.pressureBar, observed.spin.periodHours, biosphere, observed.spin.tiltDegrees,
    undefined, undefined, undefined, { composition: observed.atmosphere.composition });
  const { terrain, type, survey } = characterizeSurface(bulk, physical, seed);
  return { ...observed, bulk, type, surfaceSurvey: survey, appearance: { terrain, seed, physical,
    ...(physical.liquid ? { liquidOptics: { refractiveIndex: substances[physical.liquid].index, roughness: .09 } } : {}) } };
}

export const planets: Planet[] = ([
  {
    id: 'selene', name: '셀레네', code: 'ORI-01',
    radiusKm: 6130, fieldMicrotesla: 31, massEarth: .869, bondAlbedo: .29, temperatureC: 16,
    spin: { tiltDegrees: 24.6, azimuthDegrees: 54, primeMeridianDegrees: 12, periodHours: 26 },
    orbit: { semiMajorAxisAu: .74, eccentricity: .027, inclinationDegrees: 1.4, ascendingNodeDegrees: 14, periapsisDegrees: 12, epochMeanAnomalyDegrees: 12 },
    seed: 18, biosphere: .75, interior: { ironFraction: .31, iceFraction: .04, envelopeFraction: 0, volatileInventory: { water: .49, methane: 0, ammonia: 0, carbonDioxide: .008 }, outgassing: .000001, activity: .61, atmosphereRetention: .86, oxidation: .49 },
    atmosphere: {
      pressureBar: .84,
      composition: [{ gas: 'nitrogen', percent: 77.01 }, { gas: 'water', percent: .9 }, { gas: 'oxygen', percent: 21.1 }, { gas: 'argon', percent: .94 }, { gas: 'carbonDioxide', percent: .046 }, { gas: 'ozone', percent: .004 }],
      optics: {
        aerosols: { scaleHeightRatio: .2, opticalDepth550: .034, angstromExponent: 1.1, singleScatteringAlbedo: [.97, .97, .97], asymmetry: [.48, .53, .56] },
        absorptionScaleHeightRatio: 1.3,
        airglow: { altitudeKm: 95, widthKm: 10, zenithRadiance: [2e-9, 1.2e-8, 3e-9] },
      },
    },
    description: '넓은 바다 사이로 숲이 덮인 대륙이 이어집니다. 극지의 만년설과 계절풍을 저궤도에서 관측할 수 있습니다.',
    resources: ['물', '규산염', '바이오매스'],
  },
  {
    id: 'vesper', name: '베스퍼', code: 'ORI-02',
    radiusKm: 4820, fieldMicrotesla: 0.04, massEarth: .406, bondAlbedo: .24, temperatureC: 38,
    spin: { tiltDegrees: 11.8, azimuthDegrees: 218, primeMeridianDegrees: 76, periodHours: 31 },
    orbit: { semiMajorAxisAu: 1.02, eccentricity: .084, inclinationDegrees: 4.1, ascendingNodeDegrees: 31, periapsisDegrees: 338, epochMeanAnomalyDegrees: 35 },
    seed: 43, interior: { ironFraction: .39, iceFraction: .01, envelopeFraction: 0, volatileInventory: { water: .0001, methane: 0, ammonia: 0, carbonDioxide: .025 }, outgassing: .000008, activity: .32, atmosphereRetention: .61, oxidation: .94 },
    atmosphere: {
      pressureBar: 1.6,
      composition: [{ gas: 'carbonDioxide', percent: 95 }, { gas: 'nitrogen', percent: 3.1 }, { gas: 'argon', percent: 1.9 }],
      optics: {
        aerosols: { scaleHeightRatio: .5, opticalDepth550: .21, angstromExponent: -.2, singleScatteringAlbedo: [.94, .83, .69], asymmetry: [.46, .56, .72] },
      },
    },
    description: '적갈색 모래 평원 아래에 깊은 협곡이 발달했습니다. 일교차가 크고 황혼 무렵에는 저지대에 먼지 안개가 깔립니다.',
    resources: ['철', '구리', '규산염'],
  },
  {
    id: 'nereid', name: '네레이드', code: 'ORI-03',
    radiusKm: 69200, fieldMicrotesla: 420, massEarth: 269, bondAlbedo: .39, temperatureC: -117,
    spin: { tiltDegrees: 31.5, azimuthDegrees: 267, primeMeridianDegrees: 134, periodHours: 11 },
    orbit: { semiMajorAxisAu: 2.3, eccentricity: .048, inclinationDegrees: 2.9, ascendingNodeDegrees: 7, periapsisDegrees: 20, epochMeanAnomalyDegrees: 24 },
    seed: 77, interior: { ironFraction: .18, iceFraction: .42, envelopeFraction: .89, volatileInventory: { water: .12, methane: .29, ammonia: .18, carbonDioxide: .002 }, outgassing: .000001, activity: .84, atmosphereRetention: .99, oxidation: .24 },
    atmosphere: {
      pressureBar: .62,
      composition: [{ gas: 'hydrogen', percent: 86.88 }, { gas: 'helium', percent: 12.4 }, { gas: 'methane', percent: .6 }, { gas: 'ammonia', percent: .12 }],
      optics: {
        aerosols: { scaleHeightRatio: .5, opticalDepth550: .095, angstromExponent: .2, singleScatteringAlbedo: [.94, .95, .96], asymmetry: [.57, .59, .61] },
        absorptionScaleHeightRatio: 1,
      },
    },
    description: '두꺼운 대기의 구름 띠가 서로 다른 속도로 흐릅니다. 띠가 만나는 곳에서는 소용돌이가 길게 늘어납니다.',
    resources: ['수소', '헬륨', '메탄'],
  },
  {
    id: 'eira', name: '에이라', code: 'ORI-04',
    radiusKm: 3510, fieldMicrotesla: 0.3, massEarth: .158, bondAlbedo: .63, temperatureC: -146,
    spin: { tiltDegrees: 117.4, azimuthDegrees: 99, primeMeridianDegrees: 218, periodHours: 47 },
    orbit: { semiMajorAxisAu: 3.3, eccentricity: .15, inclinationDegrees: 12.2, ascendingNodeDegrees: 347, periapsisDegrees: 24, epochMeanAnomalyDegrees: 190 },
    seed: 94, interior: { ironFraction: .12, iceFraction: .62, envelopeFraction: 0, volatileInventory: { water: .86, methane: .22, ammonia: .15, carbonDioxide: .07 }, outgassing: .000001, activity: .18, atmosphereRetention: .44, oxidation: .12 },
    atmosphere: {
      pressureBar: .07,
      composition: [{ gas: 'nitrogen', percent: 94.5 }, { gas: 'methane', percent: 5 }, { gas: 'argon', percent: .5 }],
      optics: {
        aerosols: { scaleHeightRatio: .5, opticalDepth550: .028, angstromExponent: 1.5, singleScatteringAlbedo: [.59, .79, .95], asymmetry: [.51, .56, .62] },
        absorptionScaleHeightRatio: 1,
      },
    },
    description: '빛을 강하게 반사하는 얼음 지각이 행성 전체를 덮고 있습니다. 지각이 갈라진 곳에는 짙은 푸른 균열이 남아 있습니다.',
    resources: ['물 얼음', '메탄 얼음', '암모니아'],
  },
] satisfies Observation[]).map(observedPlanet);

export function surfaceGravity(planet: Pick<Planet, 'massEarth' | 'radiusKm'>) {
  return earthGravityParameter * planet.massEarth / planet.radiusKm ** 2 * 1000;
}

export function planetAppearance(planet: Planet): PlanetAppearance {
  let flux = planet.windAtEpoch;
  if (!flux) {
    const wind = stellarWind(star);
    const periapsis = planet.orbit.semiMajorAxisAu * (1 - planet.orbit.eccentricity);
    flux = { pressure: 0, coupled: 0, transient: 0, maximum: maximumWind(wind, periapsis) };
    addWind(flux, wind, Math.hypot(...planetPosition(planet.orbit, 0)) / auInSceneUnits, 0);
  }
  const aurora = auroralOptics(planet, flux, flux.maximum);
  const { atmosphere } = planet;
  const source = atmosphere.optics;
  const glow = source.airglow ?? aurora?.diffuse;
  const optics = atmosphereOptics({ ...atmosphere, optics: {
    ...source, airglow: glow, layers: source.layers ?? (aurora?.layer ? [aurora.layer] : undefined),
  } }, surfaceGravity(planet), planet.temperatureC, planet.radiusKm);
  if (aurora) {
    optics.weather = { ...aurora.magnetic };
    if (aurora.diffuse && glow && optics.airglow) {
      const scale = planet.radiusKm / (Math.sqrt(Math.PI) * glow.widthKm);
      const emission = aurora.diffuse.zenithRadiance.map(c => c * scale) as [number, number, number];
      optics.weather.diffuseEmission = emission;
      if (!source.airglow) optics.airglow.emission = [0, 0, 0];
    }
  }
  return cloudyAppearance(planet, optics, planet.spin.periodHours);
}

export function cloudyAppearance(planet: Pick<Planet, 'appearance' | 'radiusKm' | 'massEarth' | 'atmosphere' | 'temperatureC' | 'bulk'>,
  optics: ReturnType<typeof atmosphereOptics>, rotationHours: number): PlanetAppearance {
  const layers = optics.layers ?? [];
  const clouds = condensateClouds(planet.atmosphere, planet.temperatureC, optics, {
    radiusKm: planet.radiusKm, gravity: surfaceGravity(planet), rotationHours, envelopeFraction: planet.bulk?.envelopeFraction, physical: planet.appearance.physical,
  });
  return { ...planet.appearance, atmosphere: { ...optics, layers: [...layers, ...clouds] } };
}

export function planetPhysicalMetrics(planet: Planet, luminosity = stellarLuminosity) {
  const volumeKm3 = 4 / 3 * Math.PI * planet.radiusKm ** 3;
  return {
    gravityEarth: surfaceGravity(planet) / standardGravity,
    density: planet.massEarth * 5.9722e12 / volumeKm3,
    equilibriumTemperatureK: 278.3 * (meanOrbitalFlux(luminosity, planet.orbit.semiMajorAxisAu, planet.orbit.eccentricity) * (1 - planet.bondAlbedo)) ** .25,
  };
}

export const minZoom = 0.25;
export const maxZoom = 1.8;

export const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
