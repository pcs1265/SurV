import type { GraphicsSettings } from './graphics-settings';

// Radiance 1 approximates a white Lambertian surface under Earth sunlight
// (roughly 40,000 cd/m²). A pristine night sky is around 0.0002 cd/m².
// The procedural volume and point sprites are not calibrated measurements.
// Initial display calibration, shared by all spatial scales. A full
// photometric model of the procedural galaxy is still unavailable.
const diffuseCalibration = 8e-7;
const pointCalibration = 2e-6;

// Approximate all-sky irradiance of the unresolved stellar background in
// Earth-insolation units. Use the same physical reference in every mode;
// this is not a mode-specific ambient floor.
export const referenceSkyIrradiance = diffuseCalibration * .02;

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
