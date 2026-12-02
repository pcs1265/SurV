// Relative heights within each planet's auroral layer. Selene uses emission
// heights from Whiter et al. (2023) and the vertical ordering in ISS imagery.
// https://doi.org/10.5194/angeo-41-1-2023 · https://svs.gsfc.nasa.gov/31281/
export const auroraBands = {
  oxygenGreen: [.075, .045, .19],
  oxygenRed: [.57, .23, .26],
  nitrogen: [.055, .034, .075],
  hydrogen: [.37, .24, .38],
} as const;

export const nitrogenColor = [.45, .06, 1] as const;
export const auroraBandScales = { oxygenGreen: 12, oxygenRed: 2.4, nitrogen: 2.28, hydrogen: 5 } as const;
export const auroraLatitudeRange = 7;
export const auroraBandOffsets = [0, 2.7, -3.4] as const;
export const auroraBandStrengths = [1, .51, .29] as const;

export function auroraBand(height: number, [peak, below, above]: readonly [number, number, number]) {
  const position = (height - peak) / (height < peak ? below : above);
  const fade = Math.max(0, Math.min(1, height / .05, (1 - height) / .12));
  return Math.exp(-position * position) * fade * fade * (3 - 2 * fade);
}
