const shoulder = .65;
const white = .99;

export function srgbToLinear(value: number) {
  return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
}

export function linearToDisplay(color: number[]) {
  const peak = Math.max(...color);
  const mapped = peak > shoulder ? shoulder + (white - shoulder) * (1 - Math.exp(-(peak - shoulder) / (white - shoulder))) : peak;
  const scale = peak > 0 ? mapped / peak : 1;
  const highlight = Math.min(1, Math.max(0, (peak - 1) / 4));
  const desaturation = .28 * highlight ** 2 * (3 - 2 * highlight);
  for (let channel = 0; channel < 3; channel++) {
    const value = Math.max(0, color[channel] * scale * (1 - desaturation) + mapped * desaturation);
    color[channel] = value <= .0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - .055;
  }
}

export const hdrToneMapping = /* glsl */ `
  vec3 toneMapRadiance(vec3 radiance) {
    float peak = max(radiance.r, max(radiance.g, radiance.b));
    const float shoulder = ${shoulder};
    const float headroom = ${white} - shoulder;
    if (peak <= shoulder) return max(radiance, vec3(0.0));
    float mapped = shoulder + headroom * (1.0 - exp(-(peak - shoulder) / headroom));
    return max(vec3(0.0), mix(radiance * (mapped / peak), vec3(mapped), 0.28 * smoothstep(1.0, 5.0, peak)));
  }
`;
