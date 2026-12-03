import type { CelestialRotation } from './celestial-rotation';

export type Vec3 = readonly [number, number, number];
export type Terrain = 'ocean' | 'desert' | 'gas' | 'ice' | 'rock';
export const rgbWavelengths = [680, 550, 440] as const;
// E-folding height of the gas giant's main cloud deck, in planet radii.
export const cloudDeckScaleHeight = .012;

// Layer altitude is measured in planet radii and color is linear RGB.
export type AtmosphereLayer = { altitude: number; color: Vec3 } & (
  { kind: 'cloud'; thickness?: number; coverage: number; opacity: number; circulation?: 'fronts' | 'jets' | 'sheets' }
  | { kind: 'aurora'; latitude: number; intensity: number; thickness?: number; upperColor?: Vec3; spectrum?: 'hydrogen' }
);

// Altitude is the base of each layer. Thickness uses the same radius units.
export function atmosphereLayerThickness(layer: AtmosphereLayer) {
  return layer.thickness ?? (layer.kind === 'cloud' ? .012 : .034);
}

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
  layers?: readonly AtmosphereLayer[];
}

export interface PlanetAppearance {
  terrain: Terrain;
  seed: number;
  surfaceVariant?: 0 | 1 | 2 | 3;
  // Optional visible-light dielectric parameters for exposed liquid regions.
  liquidOptics?: { refractiveIndex: number; roughness: number };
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
  positionAt?: (hours: number) => Vec3;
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
  lights?: readonly SceneLight[];
  blackHole?: SceneBlackHole;
  // Orbit points are relative to the body's center at the requested time.
  orbits?: readonly { bodyId: string; positionAt: (hours: number) => Vec3; pointsAt: (hours: number) => readonly Vec3[] }[];
}

export interface SceneBlackHole {
  position: Vec3;
  horizonRadius: number;
  // Outer edge of the accretion disk, in horizon radii.
  diskOuterRadius: number;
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
