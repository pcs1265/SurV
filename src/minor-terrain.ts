import { seededRandom } from './galaxy';
import type { MinorBody } from './minor-bodies';
import { fractalNoise, noise, TAU } from './spherical-noise';

const saturate = (x: number) => Math.max(0, Math.min(1, x));

function smoothStep(t: number) {
  const u = saturate(t);
  return u * u * (3 - 2 * u);
}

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
    // Keep steep scarps tied to broad landforms. Feeding fine noise into
    // the scarp transition turns individual stones into narrow pinnacles.
    const relief = .64 * noise(x * 1.65, y * 1.65, z * 1.65, seed)
      + .26 * noise(x * 3.5, y * 3.5, z * 3.5, seed + 17)
      + .1 * noise(x * 7.4, y * 7.4, z * 7.4, seed + 34) - .5;
    const rock = fractalNoise(x, y, z, seed ^ 3571, 8) - .5;
    const grit = noise(x * 23, y * 23, z * 23, seed) - .5;
    const warp = .14 * rock + .035 * grit;
    const exposed = saturate(.56 + 4 * relief + rock);
    const texture = comet ? .24 + 1.22 * exposed : .84 + .4 * exposed;
    let radius = envelope + roughness * relief + .035 * rock;
    if (comet) radius += .045 * (smoothStep(.5 + 6 * relief) - .5);
    // Small blocks contribute mostly to albedo and normal detail.
    const block = smoothStep((grit - .22) * 4);
    radius += block * (comet ? .006 : .004);
    let shade = .96 + .58 * rock + .27 * relief + .14 * block;

    // Chord distance is continuous across the entire mesh. Distort the
    // bowl and rim together so even eroded edges stay aligned.
    for (const feature of features) {
      const cosine = feature.x * x + feature.y * y + feature.z * z;
      if (cosine < feature.cutoff) continue;
      const d = Math.sqrt(Math.max(0, 2 - 2 * cosine)) / feature.radius * (1 + warp);
      if (comet) {
        const pit = smoothStep((1 - d) * 1.85);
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
