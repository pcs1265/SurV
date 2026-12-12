// Visible-light emission bands, normalized to the configured auroral shell.
// Earth: O I 557.7/630.0 nm and lower N2/N2+ bands. Giant planets:
// visible atomic hydrogen, not a false-color UV or H3+ infrared image.
// https://science.nasa.gov/sun/auroras/
// https://www.spaceweather.gov/content/aurora-tutorial
// https://science.nasa.gov/photojournal/time-series-of-jupiters-aurora/
// https://doi.org/10.1029/2010JA016148
// The morphology and relative intensities are illustrative, not calibrated
// plasma precipitation or photometry for these fictional worlds.
export const auroraBands = {
  oxygenGreen: [.13, .072, .30],
  oxygenRed: [.59, .30, .30],
  nitrogen: [.065, .043, .085],
  hydrogen: [.36, .22, .40],
} as const;

export const nitrogenColor = [.38, .045, .85] as const;
export const auroraBandScales = { oxygenGreen: 9.0, oxygenRed: 1.05, nitrogen: 1.1, hydrogen: 4.5 } as const;
// Broad precipitation has less prompt nitrogen emission than bright arcs.
export const quietOval = { width: 1.65, red: .55, nitrogen: .12 } as const;
export const auroraLatitudeRange = 7;

export interface AuroraMorphology {
  offsets: readonly [number, number, number];
  strengths: readonly [number, number, number];
  width: number;
  widthActivity: number;
  diffuseWidth: number;
  diffuseStrength: number;
  capOffset: number;
  capWidth: number;
  capStrength: number;
  meander: number;
  folds: number;
  baseline: number;
  threshold: number;
  persistence: number;
  cutoff: number;
}

export const auroraMorphologies = {
  terrestrial: {
    offsets: [0, 2.5, -3.8], strengths: [1, .48, .34],
    width: .20, widthActivity: .22, diffuseWidth: 1.45, diffuseStrength: .28,
    capOffset: 5.5, capWidth: 4.6, capStrength: .035,
    meander: 4.3, folds: 2.1, baseline: .012, threshold: .20, persistence: .075,
    cutoff: 19,
  },
  giant: {
    offsets: [0, 3.3, -5.2], strengths: [1, .42, .32],
    width: .58, widthActivity: .45, diffuseWidth: 2.5, diffuseStrength: .36,
    capOffset: 7.0, capWidth: 7.5, capStrength: .15,
    meander: 3.8, folds: .85, baseline: .14, threshold: .10, persistence: .045,
    cutoff: 26,
  },
} as const satisfies Record<string, AuroraMorphology>;

export function auroraMorphology(hydrogen: boolean): AuroraMorphology {
  return hydrogen ? auroraMorphologies.giant : auroraMorphologies.terrestrial;
}

export function auroraBand(height: number, [peak, below, above]: readonly [number, number, number]) {
  const position = (height - peak) / (height < peak ? below : above);
  const fade = Math.max(0, Math.min(1, height / .05, (1 - height) / .12));
  return Math.exp(-position * position) * fade * fade * (3 - 2 * fade);
}
