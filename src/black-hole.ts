import type { SceneBlackHole } from './space-scene';
import { earthRadiusKm } from './stellar-system';

export interface BlackHole {
  id: string;
  name: string;
  type: string;
  catalogName: string;
  massSolar: number;
  diskOuterRadius: number;
}

export const blackHole: BlackHole = {
  id: 'black-hole',
  name: '녹티스 X-1',
  type: '항성질량 블랙홀',
  catalogName: 'Noctis X-1',
  massSolar: 12,
  diskOuterRadius: 11,
};

export const diskInclinations = { faceOn: 10, oblique: 74, edgeOn: 87 } as const;
export const diskInnerRadius = 3;
export const criticalImpact = 3 * Math.sqrt(3) / 2;

export function eventHorizonKm(blackHole: BlackHole) {
  // Schwarzschild radius, 2GM/c², in kilometers per solar mass.
  return 2.95325 * blackHole.massSolar;
}

export function createBlackHoleScene(blackHole: BlackHole): SceneBlackHole {
  return {
    position: [0, 0, 0],
    horizonRadius: eventHorizonKm(blackHole) / earthRadiusKm,
    diskOuterRadius: blackHole.diskOuterRadius,
  };
}
