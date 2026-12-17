// Dielectric liquid reflection: rough microfacet normals, Schlick Fresnel
// and Smith masking. Roughness is the slope scale (not perceptual roughness).
// These are illustrative water parameters; other liquids can override them.
export const defaultLiquidOptics = { refractiveIndex: 1.333, roughness: .075 } as const;
export const liquidMaterialChannels = 4;
const fresnelEncodingScale = .1;
const roughnessMin = .52;
const roughnessMax = 1.65;
const windAspect = 1.22;

// RG store coverage and premultiplied roughness; BA store premultiplied F0 and
// its valid coverage. Mipmaps average optical properties only over liquid.
// Legacy single-liquid callers retain their uniform F0 through zero A.
export function encodeLiquidMaterial(data: Uint8Array, pixel: number, coverage: number, roughness: number, f0?: number) {
  const index = pixel * liquidMaterialChannels;
  data[index] = Math.round(255 * coverage);
  data[index + 1] = Math.min(data[index], Math.round(255 * coverage * Math.max(0,
    Math.min(1, (roughness - roughnessMin) / (roughnessMax - roughnessMin)))));
  data[index + 2] = f0 === undefined ? 0 : Math.min(data[index], Math.round(255 * coverage * Math.max(0, Math.min(1, f0 / fresnelEncodingScale))));
  data[index + 3] = f0 === undefined ? 0 : data[index];
}

export function decodeLiquidF0(coverage: number, encodedF0: number, encodedCoverage: number, fallback: number) {
  return coverage > 0 ? (fresnelEncodingScale * encodedF0 + fallback * Math.max(0, coverage - encodedCoverage)) / coverage : fallback;
}

export function decodeLiquidRoughness(coverage: number, encoded: number) {
  return coverage > 0 ? roughnessMin + (roughnessMax - roughnessMin) * Math.max(0, Math.min(1, encoded / coverage)) : 1;
}

export function liquidF0(index: number) {
  const ratio = (index - 1) / (index + 1);
  return ratio * ratio;
}

// The renderer's irradiance is normalized to white Lambertian reflectance.
// Accordingly the pi in the GGX distribution cancels the Lambertian 1/pi.
export const liquidReflectionShader = /* glsl */ `
  float liquidFresnel(float cosine, float f0) {
    float x = 1.0 - clamp(cosine, 0.0, 1.0);
    float x2 = x * x;
    return f0 + (1.0 - f0) * x2 * x2 * x;
  }

  float liquidRoughness(vec2 material) {
    return mix(${roughnessMin}, ${roughnessMax}, clamp(material.g / max(material.r, 1e-6), 0.0, 1.0));
  }

  float liquidMaterialF0(vec4 material, float fallback) {
    return material.r > 0.0 ? (${fresnelEncodingScale} * material.b + fallback * max(0.0, material.r - material.a)) / material.r : fallback;
  }

  vec2 liquidReflection(vec3 n, vec3 v, vec3 l, vec3 east, float f0, float roughness, float starRadius) {
    float nv = max(0.0, dot(n, v));
    float nl = max(0.0, dot(n, l));
    if (nv <= 0.0 || nl <= 0.0) return vec2(0.0);
    vec3 sum = l + v;
    float h2 = dot(sum, sum);
    if (h2 < 1e-8) return vec2(0.0);
    vec3 h = sum * inversesqrt(h2);
    float nh = max(0.0, dot(n, h));
    float vh = max(0.0, dot(v, h));
    // Approximate the finite stellar disk by broadening the slope lobe.
    float a2 = max(.0004, roughness * roughness + .25 * starRadius * starRadius);
    // A zonal wind gives the statistical slope distribution a preferred
    // direction. Fade anisotropy near the rotation poles. The determinant
    // of the two slope scales stays constant, preserving lobe normalization.
    float aspect2 = mix(1.0, ${(windAspect * windAspect).toFixed(6)}, smoothstep(0.0, .04, dot(east, east)));
    float nh2 = nh * nh;
    float ht = dot(h, east) * inversesqrt(max(1e-6, dot(east, east)));
    float ht2 = min(max(0.0, 1.0 - nh2), ht * ht);
    float hb2 = max(0.0, 1.0 - nh2 - ht2);
    float slopes = ht2 / aspect2 + hb2 * aspect2;
    float d = nh2 * a2 + slopes;
    // A mixture of two normalized GGX slope distributions approximates
    // the narrow reflections of smooth patches and rougher wind-driven waves.
    float broadA2 = min(1.0, a2 * 6.25);
    float broadD = nh2 * broadA2 + slopes;
    float distribution = mix(a2 / (d * d), broadA2 / (broadD * broadD), .30);
    float gv = nl * sqrt(a2 + (1.0 - a2) * nv * nv);
    float gl = nv * sqrt(a2 + (1.0 - a2) * nl * nl);
    float fresnel = liquidFresnel(vh, f0);
    // Height-correlated Smith visibility times cosine of incident light.
    float specular = fresnel * distribution * nl / max(1e-6, 2.0 * (gv + gl));
    float diffuse = (1.0 - liquidFresnel(nl, f0)) * (1.0 - liquidFresnel(nv, f0));
    return vec2(specular, diffuse);
  }
`;

export function previewLiquidReflection(n: readonly number[], light: readonly number[], f0: number, roughness: number) {
  const length = Math.hypot(...light);
  const l = light.map(x => x / length);
  const nv = Math.max(0, n[2]), nl = Math.max(0, n[0] * l[0] + n[1] * l[1] + n[2] * l[2]);
  if (nv <= 0 || nl <= 0) return { specular: 0, diffuse: 0 };
  const hLength = Math.hypot(l[0], l[1], l[2] + 1);
  if (hLength < 1e-4) return { specular: 0, diffuse: 0 };
  const nh = Math.max(0, (n[0] * l[0] + n[1] * l[1] + n[2] * (l[2] + 1)) / hLength);
  const vh = Math.max(0, (l[2] + 1) / hLength);
  const a2 = Math.max(.0004, roughness * roughness + .25 * .005 ** 2);
  const eastLength = Math.hypot(n[0], n[2]);
  const polar = Math.max(0, Math.min(1, eastLength * eastLength / .04));
  const aspect2 = 1 + (windAspect * windAspect - 1) * polar * polar * (3 - 2 * polar);
  const ht = (l[0] * n[2] - (l[2] + 1) * n[0]) / (hLength * Math.max(.001, eastLength));
  const nh2 = nh * nh;
  const ht2 = Math.min(Math.max(0, 1 - nh2), ht * ht);
  const slopes = ht2 / aspect2 + Math.max(0, 1 - nh2 - ht2) * aspect2;
  const d = nh2 * a2 + slopes;
  const fresnel = (x: number) => f0 + (1 - f0) * (1 - Math.min(1, Math.max(0, x))) ** 5;
  const gv = nl * Math.sqrt(a2 + (1 - a2) * nv * nv);
  const gl = nv * Math.sqrt(a2 + (1 - a2) * nl * nl);
  const broadA2 = Math.min(1, a2 * 6.25);
  const broadD = nh2 * broadA2 + slopes;
  const distribution = .7 * a2 / (d * d) + .3 * broadA2 / (broadD * broadD);
  return { specular: fresnel(vh) * distribution * nl / Math.max(1e-6, 2 * (gv + gl)),
    diffuse: (1 - fresnel(nl)) * (1 - fresnel(nv)) };
}
