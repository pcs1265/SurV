import type { GraphicsSettings } from './graphics-settings';

// Radiance 1 approximates a white Lambertian surface under Earth sunlight
// (roughly 40,000 cd/m²). A pristine night sky is around 0.0002 cd/m².
// The procedural volume and point sprites are not calibrated measurements.
// Give diffuse light and unresolved stars independent reference conversions:
// a volume sample near 0.05 maps to about 5e-9, while points concentrate flux
// into a small visible footprint. HDR/map presentation retains its own gains.
const diffuseCalibration = 1e-7;
const pointCalibration = 2e-6;

const artistic = { stellar: 1e-4, planet: 1, sky: .65, points: .65, disk: 1 } as const;
const physical = { stellar: 1, planet: 1, sky: diffuseCalibration, points: pointCalibration, disk: 1 } as const;

// These uniforms affect emitted/reflected radiance, never incident stellar
// irradiance, atmospheric optical depths, shadows or gravitational lens paths.
export function createRadiancePolicy() {
  const stellarGain: { value: number } = { value: physical.stellar };
  const planetGain: { value: number } = { value: physical.planet };
  const skyGain: { value: number } = { value: physical.sky };
  const pointGain: { value: number } = { value: physical.points };
  const diskGain: { value: number } = { value: physical.disk };
  return {
    stellarGain, planetGain, skyGain, pointGain, diskGain,
    setMode(mode: GraphicsSettings['exposureMode']) {
      const gain = mode === 'hdr' ? artistic : physical;
      stellarGain.value = gain.stellar;
      planetGain.value = gain.planet;
      skyGain.value = gain.sky;
      pointGain.value = gain.points;
      diskGain.value = gain.disk;
    },
  };
}

export type RadiancePolicy = ReturnType<typeof createRadiancePolicy>;
