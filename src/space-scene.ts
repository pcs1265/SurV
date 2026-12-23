import type { CelestialRotation } from './celestial-rotation';

export type Vec3 = readonly [number, number, number];
export type Terrain = 'ocean' | 'desert' | 'gas' | 'ice' | 'rock';
export const rgbWavelengths = [680, 550, 440] as const;

// Layer altitude is measured in planet radii and color is linear RGB.
export type AtmosphereLayer = { altitude: number; color: Vec3 } & (
  { kind: 'cloud'; thickness?: number; coverage: number; opacity: number; condensate: import('./planet-formation').Volatile; physics: import('./cloud-physics').CloudPhysics }
  | { kind: 'aurora'; latitude: number; intensity: number; peakIntensity?: number; nitrogen?: number; thickness?: number; upperColor?: Vec3; spectrum?: 'hydrogen' }
);

// Altitude is the base of each layer. Thickness uses the same radius units.
export function atmosphereLayerThickness(layer: AtmosphereLayer) {
  return layer.thickness ?? (layer.kind === 'cloud' ? .012 : .034);
}

export interface AtmosphereOptics {
  // Altitudes and density scale heights are fractions of the planet radius.
  weather?: { field: number; internal: number; diffuseEmission?: Vec3 };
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

// Share the exact segmentation between shader warm-up and live rendering.
export function atmosphereBoundaries(atmosphere?: AtmosphereOptics) {
  if (!atmosphere) return [];
  const boundaries = (atmosphere.layers ?? []).flatMap(layer =>
    [1 + layer.altitude, 1 + layer.altitude + atmosphereLayerThickness(layer)]);
  const radius = Math.max(1 + atmosphere.height, ...boundaries);
  const profile = [atmosphere.molecules.scaleHeight, 4 * atmosphere.molecules.scaleHeight,
    2 * atmosphere.aerosols.scaleHeight];
  if (atmosphere.airglow) {
    const { altitude, width } = atmosphere.airglow;
    profile.push(altitude - 2 * width, altitude + 2 * width);
  }
  for (const altitude of profile) {
    const boundary = 1 + altitude;
    if (boundary > 1 && boundary < radius && !boundaries.some(value => Math.abs(value - boundary) < 1e-6)) boundaries.push(boundary);
  }
  return boundaries.sort((a, b) => b - a);
}

export interface PlanetAppearance {
  terrain: Terrain;
  seed: number;
  surfaceVariant?: 0 | 1 | 2 | 3;
  physical?: import('./planet-formation').PhysicalSurface;
  // Optional visible-light dielectric parameters for exposed liquid regions.
  liquidOptics?: { refractiveIndex: number; roughness: number };
  atmosphere?: AtmosphereOptics;
}

export interface ScenePlanet {
  // Physical catalog atmosphere input. Legacy is only for callers without physical inputs.
  volumeAtmosphere?: import('./engine/atmosphere/scene-volume').SceneVolumeInput;
  ring?: { inner: number; outer: number; opticalDepth: number; seed: number; thickness: number };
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
  wind?: { period: number; seed: number; activity: number };
  photosphere?: {
    spin: CelestialRotation;
    limbDarkening: number;
    surfaceContrast: number;
  };
}

export interface SpaceScene {
  // Opt-in experimental close-range sparse surface color refinement.
  terrainStreaming?: boolean;
  // Experimental airless, ringless close-range displaced terrain overlay.
  // Requires terrainStreaming; the reference sphere remains a fallback.
  terrainDisplacement?: boolean;
  // Optional opaque local geometry; no dependency on observation UI.
  meshes?: readonly import('./engine/rendering/core/local-mesh').SceneMesh[];
  minors?: import('./minor-bodies').MinorScene;
  planets: readonly ScenePlanet[];
  lights?: readonly SceneLight[];
  blackHole?: SceneBlackHole;
  // Relative orbit = C*(cos(d)-1)+S*sin(d) at the body's current anomaly.
  orbits?: readonly { bodyId: string; selectedOnly?: boolean; positionAt: (hours: number) => Vec3; basisAt: (hours: number) => readonly [Vec3, Vec3] }[];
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
