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
    // Dust spreads inward from the luminous arm, with intermittent narrow filaments.
    const laneCenter = .062 * radius + 490 * Math.sin(radius / 1730 + arm.angle);
    const separation = 450 + 400 * Math.cos(radius / 1850 - arm.angle);
    const across = offset * radius - laneCenter;
    const laneWidth = 340 + .083 * width * radius;
    const mainLane = Math.exp(-.5 * (across / laneWidth) ** 2);
    const spur = Math.exp(-.5 * ((across - separation) / (.80 * laneWidth)) ** 2);
    dust += strength * (.58 * mainLane + (.10 + .085 * Math.sin(radius / 1280)) * spur);
  }
  return [Math.min(1, young), Math.min(1, dust)] as const;
}

function averageClouds(source: Uint8Array, target: Uint8Array, lineStride: number, sampleStride: number) {
  const radius = 2;
  const last = armMapSize - 1;
  const count = 2 * radius + 1;
  const step = 4 * sampleStride;
  for (let line = 0; line < armMapSize; line++) {
    const start = 4 * line * lineStride + 1;
    let dust = radius * source[start];
    let light = radius * source[start + 1];
    for (let i = 0; i <= radius; i++) {
      const index = start + i * step;
      dust += source[index];
      light += source[index + 1];
    }
    for (let i = 0; i < armMapSize; i++) {
      const index = start + i * step;
      target[index] = Math.round(dust / count);
      target[index + 1] = Math.round(light / count);
      const entering = start + Math.min(last, i + radius + 1) * step;
      const leaving = start + Math.max(0, i - radius) * step;
      dust += source[entering] - source[leaving];
      light += source[entering + 1] - source[leaving + 1];
    }
  }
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
      const bend = noise(x / 2200, 0, z / 2200, 879) - .5;
      const [young, dust] = spiralDensity(radius, angle + bend * 570 / Math.max(3500, radius));
      const wx = x + 620 * bend;
      const wz = z + 620 * (noise(x / 1750, 0, z / 1750, 1777) - .5);
      // Use differently oriented scales so knots don't inherit the noise grid.
      const complexes = noise(wx / 1370, 0, wz / 1370, 1249);
      const knots = noise((.8 * wx + .6 * wz) / 420, 0, (.8 * wz - .6 * wx) / 420, 2903);
      const flecks = noise((.6 * wx - .8 * wz) / 270, 0, (.6 * wz + .8 * wx) / 270, 3413);
      // Interarm light fades before the spiral ends, leaving the arms to define the visible outline.
      const outerDistance = Math.max(0, radius - 29000) / 14600;
      const diffuse = Math.exp(-outerDistance * outerDistance);
      const outerArm = .7 * smoothFalloff(2.4 * young);
      const index = 4 * (row * armMapSize + column);
      data[index] = Math.round(255 * young * (.53 + .47 * clouds) * (.78 + .22 * complexes));
      const dustColumn = .18 + .82 * smoothFalloff((.72 * complexes + .28 * flecks - .12) / .72);
      data[index + 1] = Math.round(255 * dust * dustColumn);
      const clusterShape = .76 * knots + .24 * flecks;
      const clusterLight = smoothFalloff((clusterShape - .43) / .48);
      const clusters = smoothFalloff((complexes - .33) / .55) * clusterLight;
      data[index + 2] = Math.round(255 * clusters * Math.min(1, .035 * diffuse + young * 1.45));
      data[index + 3] = Math.round(255 * (.88 + .12 * clouds) * (diffuse + (1 - diffuse) * outerArm));
    }
  }

  // A single narrow prefilter retains dust lanes and star-forming knots.
  // The texture mip chain supplies scale-dependent filtering on the GPU.
  const scratch = new Uint8Array(data.length);
  for (let pass = 0; pass < 1; pass++) {
    averageClouds(data, scratch, armMapSize, 1);
    averageClouds(scratch, data, 1, armMapSize);
  }
  return data;
}
