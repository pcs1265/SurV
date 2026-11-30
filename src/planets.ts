import type { PlanetAppearance } from './space-scene';

export interface Planet {
  id: string;
  name: string;
  code: string;
  type: string;
  appearance: PlanetAppearance;
  description: string;
  gravity: string;
  temperature: string;
  air: string;
  day: string;
  resources: string[];
}

export const planets: Planet[] = [
  {
    id: 'selene', name: '셀레네', code: 'ORI-01', type: '지구형 행성',
    appearance: {
      terrain: 'ocean', seed: 18, cloudAltitude: .009,
      atmosphere: {
        height: .14,
        molecules: { scaleHeight: .029, opticalDepth550: .085 },
        aerosols: { scaleHeight: .013, opticalDepth550: .034, angstromExponent: 1.1, singleScatteringAlbedo: [.97, .97, .97], asymmetry: [.48, .53, .56] },
        absorption: { scaleHeight: .038, opticalDepth: [.005, .018, .005] },
        airglow: { altitude: .044, width: .016, emission: [.001, .008, .017] },
      },
    },
    description: '넓은 바다 사이로 숲이 덮인 대륙이 이어집니다. 극지의 만년설과 계절풍을 저궤도에서 관측할 수 있습니다.',
    gravity: '0.94 g', temperature: '16 °C', air: '질소 · 산소', day: '26시간', resources: ['물', '규산염', '바이오매스'],
  },
  {
    id: 'vesper', name: '베스퍼', code: 'ORI-02', type: '사막 행성',
    appearance: {
      terrain: 'desert', seed: 43,
      atmosphere: {
        height: .12,
        molecules: { scaleHeight: .023, opticalDepth550: .014 },
        aerosols: { scaleHeight: .022, opticalDepth550: .21, angstromExponent: -.2, singleScatteringAlbedo: [.94, .83, .69], asymmetry: [.46, .56, .72] },
      },
    },
    description: '적갈색 모래 평원 아래에 깊은 협곡이 발달했습니다. 일교차가 크고 황혼 무렵에는 저지대에 먼지 안개가 깔립니다.',
    gravity: '0.71 g', temperature: '38 °C', air: '이산화탄소', day: '31시간', resources: ['철', '구리', '규산염'],
  },
  {
    id: 'nereid', name: '네레이드', code: 'ORI-03', type: '가스 거대 행성',
    appearance: {
      terrain: 'gas', seed: 77,
      atmosphere: {
        height: .16,
        molecules: { scaleHeight: .041, opticalDepth550: .078 },
        aerosols: { scaleHeight: .019, opticalDepth550: .095, angstromExponent: .2, singleScatteringAlbedo: [.94, .95, .96], asymmetry: [.57, .59, .61] },
        absorption: { scaleHeight: .033, opticalDepth: [.11, .033, .009] },
      },
    },
    description: '두꺼운 대기의 구름 띠가 서로 다른 속도로 흐릅니다. 띠가 만나는 곳에서는 소용돌이가 길게 늘어납니다.',
    gravity: '2.28 g', temperature: '−117 °C', air: '수소 · 헬륨', day: '11시간', resources: ['수소', '헬륨', '메탄'],
  },
  {
    id: 'eira', name: '에이라', code: 'ORI-04', type: '얼음 행성',
    appearance: {
      terrain: 'ice', seed: 94,
      atmosphere: {
        height: .11,
        molecules: { scaleHeight: .032, opticalDepth550: .013 },
        aerosols: { scaleHeight: .024, opticalDepth550: .028, angstromExponent: 1.5, singleScatteringAlbedo: [.59, .79, .95], asymmetry: [.51, .56, .62] },
        absorption: { scaleHeight: .026, opticalDepth: [.033, .006, .002] },
      },
    },
    description: '빛을 강하게 반사하는 얼음 지각이 행성 전체를 덮고 있습니다. 지각이 갈라진 곳에는 짙은 푸른 균열이 남아 있습니다.',
    gravity: '0.52 g', temperature: '−146 °C', air: '질소 · 메탄', day: '47시간', resources: ['물 얼음', '메탄 얼음', '암모니아'],
  },
];

export const minZoom = 0.7;
export const maxZoom = 1.8;

export const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function zoomBy(zoom: number, difference: number) {
  return clamp(Math.round((zoom + difference) * 100) / 100, minZoom, maxZoom);
}
