// Dielectric liquid reflection: rough microfacet normals, Schlick Fresnel
// and Smith masking. Roughness is the slope scale (not perceptual roughness).
// These are illustrative water parameters; other liquids can override them.
export const defaultLiquidOptics = { refractiveIndex: 1.333, roughness: .075 } as const;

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

  vec2 liquidReflection(vec3 n, vec3 v, vec3 l, float f0, float roughness, float starRadius) {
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
    float d = nh * nh * (a2 - 1.0) + 1.0;
    float distribution = a2 / (d * d);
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
  const d = nh * nh * (a2 - 1) + 1;
  const fresnel = (x: number) => f0 + (1 - f0) * (1 - Math.min(1, Math.max(0, x))) ** 5;
  const gv = nl * Math.sqrt(a2 + (1 - a2) * nv * nv);
  const gl = nv * Math.sqrt(a2 + (1 - a2) * nl * nl);
  return { specular: fresnel(vh) * a2 / (d * d) * nl / Math.max(1e-6, 2 * (gv + gl)),
    diffuse: (1 - fresnel(nl)) * (1 - fresnel(nv)) };
}
