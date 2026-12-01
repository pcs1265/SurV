import type { SceneBlackHole } from './space-scene';
import { earthRadiusKm } from './stellar-system';

export interface BlackHole {
  id: string;
  name: string;
  type: string;
  massSolar: number;
  diskOuterRadius: number;
}

export const blackHole: BlackHole = {
  id: 'black-hole',
  name: '녹티스 X-1',
  type: '항성질량 블랙홀',
  massSolar: 12,
  diskOuterRadius: 11,
};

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
