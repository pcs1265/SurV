import { noise } from './spherical-noise';
import type { Vec3 } from './space-scene';

// Angular profiles for the bright arms and shorter segments of the galactic disk.
const arms = [
  { angle: .08, winding: 2.05, bend: -.20, width: .17, strength: 1.02, start: 4200, end: 59800, gap: 29500 },
  { angle: 1.44, winding: 1.71, bend: .31, width: .22, strength: .78, start: 9500, end: 48100, gap: 22400 },
  { angle: 3.44, winding: 1.90, bend: .23, width: .19, strength: .92, start: 5700, end: 56600, gap: 37300 },
  { angle: 4.91, winding: 1.55, bend: -.27, width: .16, strength: .72, start: 14300, end: 56200, gap: 31800 },
  { angle: -.39, winding: 2.30, bend: -.08, width: .12, strength: .48, start: 19000, end: 45400, gap: 51000 },
  { angle: 3.14, winding: 2.01, bend: .42, width: .14, strength: .44, start: 26400, end: 49500, gap: 18000 },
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
  let old = 0;
  for (const arm of arms) {
    if (radius <= arm.start || radius >= arm.end) continue;
    const center = armAngle(arm, radius, logRadius);
    const turn = (angle - center) / (2 * Math.PI);
    const offset = (turn - Math.round(turn)) * (2 * Math.PI);
    const width = armWidth(arm, radius);
    const taper = smoothFalloff((radius - arm.start) / 7500) * smoothFalloff((arm.end - radius) / 10500);
    const gap = 1 - .56 * Math.exp(-.5 * ((radius - arm.gap) / 3000) ** 2);
    const strength = arm.strength * taper * gap * (.82 + .18 * Math.sin(radius / 3700 + arm.angle));
    // Main arm, downstream stellar feathers and a weaker bifurcating branch.
    // Keep the original arm centre so existing catalogue targets stay aligned.
    const main = Math.exp(-.5 * (offset / (.77 * width)) ** 2);
    const feather = .42 * Math.exp(-.5 * ((offset + .9 * width) / (.65 * width)) ** 2);
    const branchOffset = width * (1.3 + .7 * Math.sin(radius / 6200 + arm.angle));
    const branch = .36 * smoothFalloff((radius - 12500) / 11000)
      * Math.exp(-.5 * ((offset - branchOffset) / (.43 * width)) ** 2);
    young += strength * (main + feather + branch);
    // Older stellar populations are broader and phase shifted downstream.
    // Their continuous underlying spiral is distinct from OB associations.
    old += arm.strength * taper * Math.exp(-.5 * ((offset + .30 * width) / (1.95 * width)) ** 2);
    // Dust spreads inward from the luminous arm, with intermittent narrow filaments.
    const laneCenter = .062 * radius + 490 * Math.sin(radius / 1730 + arm.angle);
    const separation = 450 + 400 * Math.cos(radius / 1850 - arm.angle);
    const across = offset * radius - laneCenter;
    const laneWidth = 180 + .052 * width * radius;
    const mainLane = Math.exp(-.5 * (across / laneWidth) ** 2);
    const spur = Math.exp(-.5 * ((across - separation) / (.80 * laneWidth)) ** 2);
    dust += strength * (.86 * mainLane + (.24 + .16 * Math.sin(radius / 1280)) * spur);
  }
  return [Math.min(1, young), Math.min(1, dust), Math.min(1, old)] as const;
}

export function spiralDensityMap(highPrecision = false) {
  const data = highPrecision ? new Float32Array(armMapSize * armMapSize * 4)
    : new Uint8Array(armMapSize * armMapSize * 4);
  const cellSize = (2 * armMapRadius) / armMapSize;
  for (let row = 0; row < armMapSize; row++) {
    const z = (row + .5) * cellSize - armMapRadius;
    for (let column = 0; column < armMapSize; column++) {
      const x = (column + .5) * cellSize - armMapRadius;
      const radius = Math.hypot(x, z);
      if (radius >= armMapRadius) continue;
      const angle = Math.atan2(z, x);
      // Correlated structure across three spatial scales. All fields are in
      // galactic coordinates, never screen coordinates. A texture texel is
      // ~137 light-years; mipmaps average unresolved star-forming complexes.
      const broad = noise(x / 5200, 0, z / 5200, 653);
      const bend = noise(x / 2400, 0, z / 2400, 879) - .5;
      const [young, dust, old] = spiralDensity(radius, angle + bend * 1150 / Math.max(3500, radius));
      const wx = x + 760 * bend;
      const wz = z + 760 * (noise(x / 1750, 0, z / 1750, 1777) - .5);
      const complexes = noise(wx / 1500, 0, wz / 1500, 1249);
      const knots = noise((.8 * wx + .6 * wz) / 470, 0, (.8 * wz - .6 * wx) / 470, 2903);
      const flecks = noise((.6 * wx - .8 * wz) / 235, 0, (.6 * wz + .8 * wx) / 235, 3413);
      const turbulent = .46 * complexes + .34 * knots + .20 * flecks;
      const birth = smoothFalloff((.55 * knots + .45 * complexes - .38) / .46);
      const ionized = birth * birth * smoothFalloff((flecks - .45) / .39);
      const envelope = Math.exp(-((Math.max(0, radius - 34000) / 14700) ** 2));
      const edge = 1 - smoothFalloff((radius - 61000) / 8500);
      const armMask = smoothFalloff(1.65 * young);
      const index = 4 * (row * armMapSize + column);
      const encode = (value: number) => {
        const clamped = Math.max(0, Math.min(1, value));
        return highPrecision ? clamped : Math.round(255 * clamped);
      };
      // R: young stars and associations, G: dust/molecular cloud surface density,
      // B: compact ionized gas, A: old stellar disk envelope.
      data[index] = encode(edge * young * (.19 + .30 * broad + 1.02 * birth));
      const filaments = .055 + 1.45 * smoothFalloff((turbulent - .32) / .48);
      data[index + 1] = encode(edge * (dust * filaments + .085 * armMask * turbulent ** 3));
      data[index + 2] = encode(edge * ionized * Math.min(1, 1.7 * young));
      data[index + 3] = encode(edge * (.90 + .10 * broad)
        * (.42 * envelope + .58 * old * (.55 + .45 * envelope)));
    }
  }

  // No image-space smoothing: the mip chain performs footprint filtering
  // without erasing resolved molecular filaments and compact H II regions.
  return data;
}
