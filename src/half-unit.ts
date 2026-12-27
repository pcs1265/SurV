// Filterable WebGL2 RGBA16F. Convert normalized samples once, before
// transfer to the renderer. The linear height never passes through RGBA8.
export function halfUnit(value: number) {
  if (value < 2 ** -14) return Math.round(value * 2 ** 24);
  const exponent = Math.floor(Math.log2(value));
  return (exponent+14)*1024 + Math.round(value * 2 ** (10-exponent));
}
