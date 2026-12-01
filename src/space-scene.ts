import type { CelestialRotation } from './celestial-rotation';

export type Vec3 = readonly [number, number, number];
export type Terrain = 'ocean' | 'desert' | 'gas' | 'ice' | 'rock';
export const rgbWavelengths = [680, 550, 440] as const;

export interface AtmosphereOptics {
  // Altitudes and density scale heights are fractions of the planet radius.
  height: number;
  molecules: { scaleHeight: number; opticalDepth550: number };
  aerosols: {
    scaleHeight: number;
    opticalDepth550: number;
    angstromExponent: number;
    singleScatteringAlbedo: Vec3;
    asymmetry: Vec3;
  };
  absorption?: { scaleHeight: number; opticalDepth: Vec3 };
  airglow?: { altitude: number; width: number; emission: Vec3 };
}

export interface PlanetAppearance {
  terrain: Terrain;
  seed: number;
  surfaceVariant?: 0 | 1 | 2 | 3;
  cloudAltitude?: number;
  atmosphere?: AtmosphereOptics;
}

export interface ScenePlanet {
  id: string;
  position: Vec3;
  radius: number;
  rotation?: Vec3;
  spin?: CelestialRotation;
  appearance: PlanetAppearance;
}

export interface SceneLight {
  position: Vec3;
  radius: number;
  // Linear RGB and irradiance measured at one scene unit from the source.
  color: Vec3;
  irradiance: number;
  photosphere?: {
    spin: CelestialRotation;
    limbDarkening: number;
    surfaceContrast: number;
  };
}

export interface SpaceScene {
  planets: readonly ScenePlanet[];
  light: SceneLight;
  orbits?: readonly { planetId: string; points: readonly Vec3[] }[];
}

export interface OrthographicBounds {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

interface CameraPose {
  position: Vec3;
  target: Vec3;
  up?: Vec3;
  near: number;
  far: number;
  exposure?: number;
}

export type SpaceCamera = CameraPose & (
  { projection: 'orthographic'; bounds: OrthographicBounds }
  | {
    projection: 'perspective';
    verticalFov: number;
    // Position of the optical axis in viewport coordinates, with (0, 0) at top left.
    center?: readonly [number, number];
  }
);
