import { seededRandom } from './galaxy';
import type { MinorBody } from './minor-bodies';
import { fractalNoise, noise, TAU } from './spherical-noise';

const saturate = (x: number) => Math.max(0, Math.min(1, x));

export function minorTerrain(body: Pick<MinorBody, 'kind' | 'seed' | 'radiusKm'>) {
  const { seed, radiusKm } = body;
  const comet = body.kind === 'comet';
  const random = seededRandom(seed);
  const roundness = saturate(radiusKm / 220);
  const width = .64 + .22 * random() + .1 * roundness;
  const height = width * (.75 + .22 * random());
  const taper = (random() - .5) * .29;
  const roughness = .39 - .18 * roundness;
  function direction() {
    const y = 2 * random() - 1, angle = TAU * random();
    const r = Math.sqrt(1 - y * y);
    return { x: r * Math.cos(angle), y, z: r * Math.sin(angle) };
  }
  // Intersect the parent body with oblique fracture planes, then weather
  // the edges. Larger asteroids retain a rounder overall envelope.
  const faces = Array.from({ length: 16 }, () => ({
    ...direction(), offset: .69 + .2 * random() + .13 * roundness,
  }));
  const features = Array.from({ length: comet ? 48 : 164 }, (_, i) => {
    const radius = comet ? .04 + .17 * random() ** 3 : (.42 + .16 * random()) / Math.sqrt(1 + i * .69);
    return { ...direction(), radius, cutoff: 1 - 1.6 * radius ** 2, depth: .18 + .2 * random() };
  });

  return (x: number, y: number, z: number) => {
    let envelope = 1;
    for (const face of faces) {
      const projection = face.x * x + face.y * y + face.z * z;
      if (projection > face.offset) envelope = Math.min(envelope, face.offset / projection);
    }
    const relief = fractalNoise(x, y, z, seed, 1.65) - .5;
    const rock = fractalNoise(x, y, z, seed ^ 3571, 8) - .5;
    const grit = noise(x * 23, y * 23, z * 23, seed) - .5;
    const warp = .24 * rock + .1 * grit;
    // Dust fills low areas. Exposed comet scarps break abruptly into
    // smoother deposits, with isolated blocks standing above them.
    const exposed = saturate(.56 + 4 * relief + rock);
    const texture = comet ? .24 + 1.22 * exposed : .84 + .4 * exposed;
    let radius = envelope + roughness * relief + texture * (.063 * rock + .012 * grit);
    if (comet) radius += .085 * saturate(16 * (relief + .28 * rock)) - .04;
    const block = saturate((grit - .25) * 6);
    radius += block * texture * (comet ? .033 : .018);
    let shade = .96 + .58 * rock + .27 * relief + .14 * block;

    // Chord distance is continuous across the entire mesh. Distort the
    // bowl and rim together so even eroded edges stay aligned.
    for (const feature of features) {
      const cosine = feature.x * x + feature.y * y + feature.z * z;
      if (cosine < feature.cutoff) continue;
      const d = Math.sqrt(Math.max(0, 2 - 2 * cosine)) / feature.radius * (1 + warp);
      if (comet) {
        const pit = saturate((1 - d) * 4);
        radius -= feature.radius * feature.depth * pit;
        shade *= 1 - .38 * pit;
      } else {
        const bowl = Math.max(0, 1 - d * d);
        const rim = Math.exp(-((d - 1) ** 2) * 34);
        radius += feature.radius * (rim * .067 - feature.depth * bowl);
        shade *= 1 + .14 * rim - .32 * bowl;
      }
    }
    const crossSection = radius * (1 + taper * x);
    return { x: x * radius, y: y * height * crossSection, z: z * width * crossSection, shade, texture };
  };
}
