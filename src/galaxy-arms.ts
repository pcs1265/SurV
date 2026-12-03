import { noise } from './spherical-noise';
import type { Vec3 } from './space-scene';

// Angular profiles for the bright arms and shorter segments of the galactic disk.
const arms = [
  { angle: .08, winding: 2.05, bend: -.20, width: .17, strength: 1.02, start: 4200, end: 59800, gap: 29500 },
  { angle: 1.44, winding: 1.71, bend: .31, width: .22, strength: .64, start: 9500, end: 48100, gap: 22400 },
  { angle: 3.44, winding: 1.90, bend: .23, width: .19, strength: .92, start: 5700, end: 56600, gap: 37300 },
  { angle: 4.91, winding: 1.55, bend: -.27, width: .16, strength: .54, start: 14300, end: 56200, gap: 31800 },
  { angle: -.39, winding: 2.30, bend: -.08, width: .12, strength: .40, start: 19000, end: 45400, gap: 51000 },
  { angle: 3.14, winding: 2.01, bend: .42, width: .14, strength: .35, start: 26400, end: 49500, gap: 18000 },
];

export const armMapSize = 1024;
export const armMapRadius = 70000;

function smoothFalloff(value: number) {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
}

function armAngle(arm: typeof arms[number], radius: number, logRadius: number) {
  return arm.angle + arm.winding * logRadius + arm.bend * Math.sin(.9 * logRadius + arm.angle)
    + .075 * Math.sin(radius / 5800 + arm.angle);
}

function armWidth(arm: typeof arms[number], radius: number) {
  return arm.width * (1 + .23 * Math.sin(radius / 7400 - arm.angle));
}

export function armPosition(index: number, radialSample: number, offset: number, height: number): Vec3 {
  const arm = arms[index];
  const radius = arm.start + 6500 + radialSample * (arm.end - arm.start - 14500);
  const angle = armAngle(arm, radius, Math.log1p(radius / 5500)) + offset * armWidth(arm, radius);
  return [radius * Math.cos(angle), height, radius * Math.sin(angle)];
}

export function spiralDensity(radius: number, angle: number) {
  const logRadius = Math.log1p(radius / 5500);
  let young = 0;
  let dust = 0;
  for (const arm of arms) {
    if (radius <= arm.start || radius >= arm.end) continue;
    const center = armAngle(arm, radius, logRadius);
    const turn = (angle - center) / (2 * Math.PI);
    const offset = (turn - Math.round(turn)) * (2 * Math.PI);
    const width = armWidth(arm, radius);
    const taper = smoothFalloff((radius - arm.start) / 7500) * smoothFalloff((arm.end - radius) / 10500);
    const gap = 1 - .78 * Math.exp(-.5 * ((radius - arm.gap) / 3000) ** 2);
    const strength = arm.strength * taper * gap * (.82 + .18 * Math.sin(radius / 3700 + arm.angle));
    young += strength * Math.exp(-.5 * (offset / width) ** 2);
    dust += strength * Math.exp(-.5 * ((offset - .10) / (.64 * width)) ** 2);
  }
  return [Math.min(1, young), Math.min(1, dust)] as const;
}

export function spiralDensityMap() {
  const data = new Uint8Array(armMapSize * armMapSize * 4);
  const cellSize = (2 * armMapRadius) / armMapSize;
  for (let row = 0; row < armMapSize; row++) {
    const z = (row + .5) * cellSize - armMapRadius;
    for (let column = 0; column < armMapSize; column++) {
      const x = (column + .5) * cellSize - armMapRadius;
      const radius = Math.hypot(x, z);
      if (radius >= armMapRadius) continue;
      const angle = Math.atan2(z, x);
      const clouds = noise(x / 4800, 0, z / 4800, 653);
      const lanes = noise(x / 1650, 0, z / 1650, 879);
      const knots = .64 * noise(x / 980, 0, z / 980, 1249)
        + .36 * noise(x / 360, 0, z / 360, 2903);
      const [young, dust] = spiralDensity(radius, angle + (lanes - .5) * .12);
      // Interarm light fades before the spiral ends, leaving the arms to define the visible outline.
      const outerDistance = Math.max(0, radius - 29000) / 14600;
      const diffuse = Math.exp(-outerDistance * outerDistance);
      const outerArm = .7 * smoothFalloff(2.4 * young);
      const index = 4 * (row * armMapSize + column);
      data[index] = Math.round(255 * young * (.60 + .40 * clouds));
      data[index + 1] = Math.round(255 * dust * (.28 + .72 * lanes));
      data[index + 2] = Math.round(255 * smoothFalloff((knots - .53) / .29) * Math.min(1, .07 * diffuse + young * 1.75));
      data[index + 3] = Math.round(255 * (.88 + .12 * clouds) * (diffuse + (1 - diffuse) * outerArm));
    }
  }
  return data;
}
