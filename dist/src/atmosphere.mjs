import { clamp } from './planets.mjs';

export const atmosphereRadius = 1.14;
const outerRadiusSquared = atmosphereRadius ** 2;
const sunX = -.68;
const sunY = -.48;
const sunZ = Math.sqrt(1 - sunX ** 2 - sunY ** 2);
const rayleighPhase = .75 * (1 + sunZ ** 2);
const anisotropy = .6;
const miePhase = (1 - anisotropy ** 2) / (1 + anisotropy ** 2 - 2 * anisotropy * sunZ) ** 1.5;

export function sunDot(x, y, z) {
  return x * sunX + y * sunY + z * sunZ;
}

function molecularDensity(height) {
  return Math.exp(-height / .035);
}

function solarColumn(radiusSquared, alongSun) {
  const distance = Math.sqrt(outerRadiusSquared - radiusSquared + alongSun ** 2) - alongSun;
  const step = distance / 6;
  let column = 0;
  for (let t = step / 2; t < distance; t += step) {
    const height = Math.sqrt(radiusSquared + t * (2 * alongSun + t)) - 1;
    column += molecularDensity(Math.max(0, height));
  }
  return column * step;
}

export function traceAtmosphere(x, y, front, back) {
  const radiusSquared = x * x + y * y;
  const steps = 12;
  const step = (front - back) / steps;
  let viewColumn = 0;
  let red = 0, green = 0, blue = 0, haze = 0;

  for (let index = 0; index < steps; index++) {
    const z = front - (index + .5) * step;
    const radius = radiusSquared + z * z;
    const height = Math.sqrt(radius) - 1;
    const density = molecularDensity(height) * step;
    const towardSun = sunDot(x, y, z);
    const clearance = radius - towardSun * towardSun - 1;
    // Soften the edge of the planet's shadow to approximate the Sun's visible disc.
    const exposure = towardSun >= 0 ? 1 : clamp(clearance / .012 + .5, 0, 1);
    if (exposure > 0) {
      const sunColumn = solarColumn(radius, towardSun);
      const transmission = exposure * Math.exp(-1.6 * (viewColumn + density / 2));
      const molecular = density * transmission * rayleighPhase;
      red += molecular * Math.exp(-.9 * sunColumn);
      green += molecular * Math.exp(-2.0 * sunColumn);
      blue += molecular * Math.exp(-4.2 * sunColumn);
      haze += Math.exp(-height / .021 - 1.5 * sunColumn) * step * transmission * miePhase;
    }
    viewColumn += density;
  }

  return { red, green, blue, haze, viewColumn };
}
