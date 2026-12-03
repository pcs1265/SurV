// Angular profiles for the bright arms and shorter segments of the galactic disk.
const arms = [
  { angle: .08, winding: 2.05, bend: -.20, width: .17, strength: 1.02, start: 4200, end: 59800, gap: 29500 },
  { angle: 1.44, winding: 1.71, bend: .31, width: .22, strength: .64, start: 9500, end: 48100, gap: 22400 },
  { angle: 3.44, winding: 1.90, bend: .23, width: .19, strength: .92, start: 5700, end: 56600, gap: 37300 },
  { angle: 4.91, winding: 1.55, bend: -.27, width: .16, strength: .54, start: 14300, end: 56200, gap: 31800 },
  { angle: -.39, winding: 2.30, bend: -.08, width: .12, strength: .40, start: 19000, end: 45400, gap: 51000 },
  { angle: 3.14, winding: 2.01, bend: .42, width: .14, strength: .35, start: 26400, end: 49500, gap: 18000 },
];

export const armMapSize = 512;
export const armMapRadius = 63000;

function smoothFalloff(value: number) {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
}

export function spiralDensity(radius: number, angle: number) {
  const logRadius = Math.log1p(radius / 5500);
  let young = 0;
  let dust = 0;
  for (const arm of arms) {
    if (radius <= arm.start || radius >= arm.end) continue;
    const wave = .9 * logRadius + arm.angle;
    const center = arm.angle + arm.winding * logRadius + arm.bend * Math.sin(wave)
      + .075 * Math.sin(radius / 5800 + arm.angle);
    const turn = (angle - center) / (2 * Math.PI);
    const offset = (turn - Math.round(turn)) * (2 * Math.PI);
    const width = arm.width * (1 + .23 * Math.sin(radius / 7400 - arm.angle));
    const taper = smoothFalloff((radius - arm.start) / 7500) * smoothFalloff((arm.end - radius) / 10500);
    const gap = 1 - .78 * Math.exp(-.5 * ((radius - arm.gap) / 3000) ** 2);
    const strength = arm.strength * taper * gap * (.82 + .18 * Math.sin(radius / 3700 + arm.angle));
    young += strength * Math.exp(-.5 * (offset / width) ** 2);
    dust += strength * Math.exp(-.5 * ((offset - .10) / (.64 * width)) ** 2);
  }
  return [Math.min(1, young), Math.min(1, dust)] as const;
}

export function spiralDensityMap() {
  const data = new Uint8Array(armMapSize * armMapSize * 2);
  const cellSize = (2 * armMapRadius) / armMapSize;
  for (let row = 0; row < armMapSize; row++) {
    const z = (row + .5) * cellSize - armMapRadius;
    for (let column = 0; column < armMapSize; column++) {
      const x = (column + .5) * cellSize - armMapRadius;
      const [young, dust] = spiralDensity(Math.hypot(x, z), Math.atan2(z, x));
      const index = 2 * (row * armMapSize + column);
      data[index] = Math.round(255 * young);
      data[index + 1] = Math.round(255 * dust);
    }
  }
  return data;
}
