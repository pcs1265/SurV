// The transport pass stores unexposed optical radiance, before eclipse
// and ring modulation in the composite. Exclude its output samplers,
// display gain and inputs confined to the solid surface shader. Include
// identity and content revision for every potentially relevant texture.
const excluded = new Set(['atmosphereLightAtlas','atmosphereTransmissionAtlas',
  'atmospherePrimaryAtlas','atmosphereSecondaryAtlas','radianceScale','planetGain',
  // Sparse pages change solid surface shading, not the reference-sphere
  // atmospheric transport. Revisit this when actual displaced depth is used.
  'terrainPagesReady','terrainPageAtlas','terrainPageTable','terrainBaseFaceSize',
  'terrainPageLiquidAtlas','terrainPagesHaveLiquid',
  // These names do not occur in the transport bake shader. Keep `terrain`
  // (the gas deck map), weather, optical LUTs and geometry inputs in the key.
  'surfaceTerrain','liquidMask','hasLiquid','liquidOptics','thermalPower',
  'terrainHorizonA','terrainHorizonB','terrainHorizonReady']);

// The atlas constructs its own rays. Eclipse and ring modulation are
// evaluated in sampleAtmosphere, not in the atlas bake. Those functions
// are also compiled out of atmosphereAtlasBakeShader.
const compositeOnly = new Set(['planetProjection','planetInverseProjection','planetViewportSize',
  'bodySunDirection','eclipseCount','eclipseStar','eclipseDisk','ringTransmissionMap','ringBounds','shadowPixelSize']);
// A solid, layer-free atmosphere with no diffuse auroral footprint has
// no body-fixed spatial variation. Do not invalidate it on body spin.
// Keep all dynamic inputs for cloudy/auroral/gas atmospheres.
const clearOnly = new Set(['viewToBody','viewToMagnetic','bodyToMagnetic','cloudRotation',
  'weatherReady','weatherMap','weatherGrid','weatherRows','cloudDetail','cloudNoiseMap','cloudNoiseReady',
  'auroraIntegralMap','auroraIntegralReady','diffuseAurora']);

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

export function transportInputKey(uniforms: Record<string,{value:unknown}>,bakeDefines?:Readonly<Record<string,unknown>>) {
  try {
    const clear = bakeDefines?.PLANET_GAS_GIANT === 0 && bakeDefines.ATMOSPHERE_LAYERS === 0
      && !('DIFFUSE_AURORA' in bakeDefines) && !('SURV_VOLUME_TRANSPORT' in bakeDefines);
    const orthographic = bakeDefines !== undefined && uniforms.perspective?.value === false;
    return JSON.stringify(Object.entries(uniforms).filter(([name]) => !excluded.has(name)
      && !(bakeDefines && compositeOnly.has(name)) && !(clear && clearOnly.has(name))
      && !(orthographic && (name==='centerInView'||name==='bodyRadius')))
      .map(([name, uniform]) => [name,snapshot(uniform.value)]));
  } catch { return undefined; }
}
