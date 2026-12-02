import type { PlanetAppearance } from './space-scene';
import type { CelestialRotation } from './celestial-rotation';
import { atmosphereOptics, type PlanetAtmosphere } from './atmosphere';
import { earthGravityParameter, standardGravity, stellarLuminosity, type Orbit } from './stellar-system';

export interface Planet {
  id: string;
  name: string;
  code: string;
  type: string;
  appearance: Omit<PlanetAppearance, 'atmosphere'>;
  description: string;
  temperatureC: number;
  massEarth: number;
  radiusKm: number;
  bondAlbedo: number;
  spin: CelestialRotation;
  orbit: Orbit;
  atmosphere: PlanetAtmosphere;
  resources: string[];
}

export const planets: Planet[] = [
  {
    id: 'selene', name: '셀레네', code: 'ORI-01', type: '지구형 행성',
    radiusKm: 6130, massEarth: .869, bondAlbedo: .29, temperatureC: 16,
    spin: { tiltDegrees: 24.6, azimuthDegrees: 54, primeMeridianDegrees: 12, periodHours: 26 },
    orbit: { semiMajorAxisAu: .74, eccentricity: .027, inclinationDegrees: 1.4, ascendingNodeDegrees: 14, periapsisDegrees: 12, epochMeanAnomalyDegrees: 12 },
    appearance: { terrain: 'ocean', seed: 18 },
    atmosphere: {
      pressureBar: .84,
      composition: [{ gas: 'nitrogen', percent: 77.91 }, { gas: 'oxygen', percent: 21.1 }, { gas: 'argon', percent: .94 }, { gas: 'carbonDioxide', percent: .046 }, { gas: 'ozone', percent: .004 }],
      optics: {
        height: .14,
        molecularScaleHeight: .029,
        aerosols: { scaleHeight: .013, opticalDepth550: .034, angstromExponent: 1.1, singleScatteringAlbedo: [.97, .97, .97], asymmetry: [.48, .53, .56] },
        absorptionScaleHeight: .038,
        airglow: { altitude: .044, width: .016, emission: [.001, .008, .017] },
        layers: [
          { kind: 'cloud', altitude: .009, thickness: .014, color: [.79, .87, .95], coverage: .56, opacity: .78 },
          { kind: 'aurora', altitude: 90 / 6130, thickness: 335 / 6130, latitude: 69,
            color: [.24, 1, .26], upperColor: [1, .035, .024], intensity: .27 },
        ],
      },
    },
    description: '넓은 바다 사이로 숲이 덮인 대륙이 이어집니다. 극지의 만년설과 계절풍을 저궤도에서 관측할 수 있습니다.',
    resources: ['물', '규산염', '바이오매스'],
  },
  {
    id: 'vesper', name: '베스퍼', code: 'ORI-02', type: '사막 행성',
    radiusKm: 4820, massEarth: .406, bondAlbedo: .24, temperatureC: 38,
    spin: { tiltDegrees: 11.8, azimuthDegrees: 218, primeMeridianDegrees: 76, periodHours: 31 },
    orbit: { semiMajorAxisAu: 1.02, eccentricity: .084, inclinationDegrees: 4.1, ascendingNodeDegrees: 31, periapsisDegrees: 338, epochMeanAnomalyDegrees: 35 },
    appearance: { terrain: 'desert', seed: 43 },
    atmosphere: {
      pressureBar: 1.6,
      composition: [{ gas: 'carbonDioxide', percent: 95 }, { gas: 'nitrogen', percent: 3.1 }, { gas: 'argon', percent: 1.9 }],
      optics: {
        height: .12,
        molecularScaleHeight: .023,
        aerosols: { scaleHeight: .022, opticalDepth550: .21, angstromExponent: -.2, singleScatteringAlbedo: [.94, .83, .69], asymmetry: [.46, .56, .72] },
      },
    },
    description: '적갈색 모래 평원 아래에 깊은 협곡이 발달했습니다. 일교차가 크고 황혼 무렵에는 저지대에 먼지 안개가 깔립니다.',
    resources: ['철', '구리', '규산염'],
  },
  {
    id: 'nereid', name: '네레이드', code: 'ORI-03', type: '가스 거대 행성',
    radiusKm: 69200, massEarth: 269, bondAlbedo: .39, temperatureC: -117,
    spin: { tiltDegrees: 31.5, azimuthDegrees: 267, primeMeridianDegrees: 134, periodHours: 11 },
    orbit: { semiMajorAxisAu: 2.3, eccentricity: .048, inclinationDegrees: 2.9, ascendingNodeDegrees: 7, periapsisDegrees: 20, epochMeanAnomalyDegrees: 24 },
    appearance: { terrain: 'gas', seed: 77 },
    atmosphere: {
      pressureBar: .62,
      composition: [{ gas: 'hydrogen', percent: 87 }, { gas: 'helium', percent: 12.4 }, { gas: 'methane', percent: .6 }],
      optics: {
        height: .16,
        molecularScaleHeight: .041,
        aerosols: { scaleHeight: .019, opticalDepth550: .095, angstromExponent: .2, singleScatteringAlbedo: [.94, .95, .96], asymmetry: [.57, .59, .61] },
        absorptionScaleHeight: .033,
        layers: [
          { kind: 'cloud', altitude: .012, thickness: .008, color: [.81, .66, .95], coverage: .52, opacity: .48 },
          { kind: 'cloud', altitude: .026, thickness: .012, color: [.88, .9, 1], coverage: .36, opacity: .29 },
          // Galileo saw visible hydrogen emission as red. The published blue image is tinted.
          { kind: 'aurora', spectrum: 'hydrogen', altitude: .026, thickness: .023, latitude: 72,
            color: [1, .17, .12], intensity: .13 },
        ],
      },
    },
    description: '두꺼운 대기의 구름 띠가 서로 다른 속도로 흐릅니다. 띠가 만나는 곳에서는 소용돌이가 길게 늘어납니다.',
    resources: ['수소', '헬륨', '메탄'],
  },
  {
    id: 'eira', name: '에이라', code: 'ORI-04', type: '얼음 행성',
    radiusKm: 3510, massEarth: .158, bondAlbedo: .63, temperatureC: -146,
    spin: { tiltDegrees: 117.4, azimuthDegrees: 99, primeMeridianDegrees: 218, periodHours: 47 },
    orbit: { semiMajorAxisAu: 3.3, eccentricity: .15, inclinationDegrees: 12.2, ascendingNodeDegrees: 347, periapsisDegrees: 24, epochMeanAnomalyDegrees: 190 },
    appearance: { terrain: 'ice', seed: 94 },
    atmosphere: {
      pressureBar: .07,
      composition: [{ gas: 'nitrogen', percent: 94.5 }, { gas: 'methane', percent: 5 }, { gas: 'argon', percent: .5 }],
      optics: {
        height: .11,
        molecularScaleHeight: .032,
        aerosols: { scaleHeight: .024, opticalDepth550: .028, angstromExponent: 1.5, singleScatteringAlbedo: [.59, .79, .95], asymmetry: [.51, .56, .62] },
        absorptionScaleHeight: .026,
      },
    },
    description: '빛을 강하게 반사하는 얼음 지각이 행성 전체를 덮고 있습니다. 지각이 갈라진 곳에는 짙은 푸른 균열이 남아 있습니다.',
    resources: ['물 얼음', '메탄 얼음', '암모니아'],
  },
];

export function surfaceGravity(planet: Planet) {
  return earthGravityParameter * planet.massEarth / planet.radiusKm ** 2 * 1000;
}

export function planetAppearance(planet: Planet): PlanetAppearance {
  return { ...planet.appearance, atmosphere: atmosphereOptics(planet.atmosphere, surfaceGravity(planet)) };
}

export function planetPhysicalMetrics(planet: Planet, luminosity = stellarLuminosity) {
  const volumeKm3 = 4 / 3 * Math.PI * planet.radiusKm ** 3;
  return {
    gravityEarth: surfaceGravity(planet) / standardGravity,
    density: planet.massEarth * 5.9722e12 / volumeKm3,
    equilibriumTemperatureK: 278.3 * (luminosity * (1 - planet.bondAlbedo)) ** .25
      / Math.sqrt(planet.orbit.semiMajorAxisAu),
  };
}

export const minZoom = 0.7;
export const maxZoom = 1.8;

export const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function zoomBy(zoom: number, difference: number) {
  return clamp(Math.round((zoom + difference) * 100) / 100, minZoom, maxZoom);
}
