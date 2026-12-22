// The transport pass stores unexposed optical radiance, before eclipse
// and ring modulation in the composite. Exclude only its output samplers
// and final-display gain. Include texture identity and content revision.
const excluded = new Set(['atmosphereLightAtlas','atmosphereTransmissionAtlas',
  'atmospherePrimaryAtlas','atmosphereSecondaryAtlas','radianceScale','planetGain',
  // Sparse pages change solid surface shading, not the reference-sphere
  // atmospheric transport. Revisit this when actual displaced depth is used.
  'terrainPagesReady','terrainPageAtlas','terrainPageTable','terrainBaseFaceSize',
  'terrainPageLiquidAtlas','terrainPagesHaveLiquid']);

function snapshot(value: unknown): unknown {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Nonfinite shader input');
    return Object.is(value,-0) ? '-0' : value;
  }
  if (Array.isArray(value) || ArrayBuffer.isView(value) && !(value instanceof DataView))
    return Array.from(value as ArrayLike<unknown>, snapshot);
  if (typeof value === 'object' && value) {
    const v = value as { isTexture?: boolean; id?: number; version?: number; toArray?: () => number[] };
    if (v.isTexture) return ['texture',v.id,v.version];
    if (typeof v.toArray === 'function') return snapshot(v.toArray());
  }
  throw new Error('Unsupported shader input');
}

export function transportInputKey(uniforms: Record<string,{value:unknown}>) {
  try {
    return JSON.stringify(Object.entries(uniforms).filter(([name]) => !excluded.has(name))
      .map(([name, uniform]) => [name,snapshot(uniform.value)]));
  } catch { return undefined; }
}
