import { orionSystem } from './galaxy';
import { formationRegions, measuredStars } from './galactic-catalog';
import type { Vec3 } from './space-scene';

export const solarReference = orionSystem.position;
const sunRadius = Math.hypot(solarReference[0], solarReference[2]);
const towardCenter = [-solarReference[0] / sunRadius, -solarReference[2] / sunRadius] as const;

function inGalaxy(x: number, y: number, z: number): Vec3 {
  return [
    solarReference[0] + towardCenter[0] * x + towardCenter[1] * y,
    solarReference[1] + z,
    solarReference[2] + towardCenter[1] * x - towardCenter[0] * y,
  ];
}

export const catalogStars = measuredStars.map(([x, y, z, magnitude, temperature]) => ({
  position: inGalaxy(x, y, z), magnitude, temperature,
}));

export const catalogSkyPoints = catalogStars.map(star => ({
  position: star.position,
  size: 1,
  tone: Math.min(1, 10 ** (-.4 * (star.magnitude - 4.5))),
}));

const centers = formationRegions.map(([x, y, z, uncertainty]) => ({
  position: inGalaxy(x, y, z), uncertainty, distance: Math.hypot(x, y, z),
}));

export const formationGrid = {
  width: 128, height: 32, depth: 128,
  span: [100000, 6400, 100000] satisfies Vec3,
};

export function formationDensity() {
  const { width, height, depth, span } = formationGrid;
  const cellX = span[0] / width, cellY = span[1] / height, cellZ = span[2] / depth;
  const density = new Float32Array(width * height * depth);
  for (const { position: [x, y, z], uncertainty, distance } of centers) {
    // Smooth the sparse radio tracers into a spatial prior, with broader kernels for less certain distances.
    const spread = 700 + Math.min(850, distance * uncertainty * .2);
    const heightSpread = 210;
    const ix = (.5 + x / span[0]) * width - .5;
    const iy = (.5 + y / span[1]) * height - .5;
    const iz = (.5 + z / span[2]) * depth - .5;
    for (let k = Math.max(0, Math.floor(iz - 3 * spread / cellZ)); k <= Math.min(depth - 1, Math.ceil(iz + 3 * spread / cellZ)); k++) {
      for (let j = Math.max(0, Math.floor(iy - 3 * heightSpread / cellY)); j <= Math.min(height - 1, Math.ceil(iy + 3 * heightSpread / cellY)); j++) {
        for (let i = Math.max(0, Math.floor(ix - 3 * spread / cellX)); i <= Math.min(width - 1, Math.ceil(ix + 3 * spread / cellX)); i++) {
          const distanceSquared = ((i - ix) * cellX / spread) ** 2
            + ((j - iy) * cellY / heightSpread) ** 2 + ((k - iz) * cellZ / spread) ** 2;
          density[i + width * (j + height * k)] += Math.exp(-.5 * distanceSquared);
        }
      }
    }
  }
  return Uint8Array.from(density, value => Math.round(255 * (1 - Math.exp(-.58 * value))));
}
