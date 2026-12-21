// Compare the actual shader input representation, never round the
// high/low observer used by stellar position and extinction calculations.
export function gpuInputsEqual(a: ArrayLike<number>, b: ArrayLike<number>) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!Object.is(Math.fround(a[i]), Math.fround(b[i]))) return false;
  return true;
}

export function diffuseViewKey(origin: readonly number[], inverseProjection: readonly number[],
  viewToGalaxy: readonly number[], width: number, height: number, overview: boolean, budget: number) {
  const scale = Math.min(overview ? 1 : .70, Math.sqrt(budget / (width * height)));
  const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
  return [...origin, ...inverseProjection, ...viewToGalaxy, w, h,
    Number(overview), budget, Number(w < width || h < height)].map(Math.fround);
}
