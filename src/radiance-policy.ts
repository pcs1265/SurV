import type { GraphicsSettings } from './graphics-settings';

// The procedural sky/disk models use illustrative radiance units, not measured
// photometry. Keep their single calibration separate from presentation gains.
const skyCalibration = 1e-4;

const artistic = { stellar: 1e-4, planet: 1, sky: .65, disk: 1 } as const;
const physical = { stellar: 1, planet: 1, sky: skyCalibration, disk: 1 } as const;

// These uniforms affect emitted/reflected radiance, never incident stellar
// irradiance, atmospheric optical depths, shadows or gravitational lens paths.
export function createRadiancePolicy() {
  const stellarGain: { value: number } = { value: physical.stellar };
  const planetGain: { value: number } = { value: physical.planet };
  const skyGain: { value: number } = { value: physical.sky };
  const diskGain: { value: number } = { value: physical.disk };
  return {
    stellarGain, planetGain, skyGain, diskGain,
    setMode(mode: GraphicsSettings['exposureMode']) {
      const gain = mode === 'hdr' ? artistic : physical;
      stellarGain.value = gain.stellar;
      planetGain.value = gain.planet;
      skyGain.value = gain.sky;
      diskGain.value = gain.disk;
    },
  };
}

export type RadiancePolicy = ReturnType<typeof createRadiancePolicy>;
