export function approach(current: number, target: number, elapsed: number) {
  const remaining = (current - target) * Math.exp(-elapsed / 55);
  return Math.abs(remaining) < .0005 ? target : target + remaining;
}

export function nearestAngle(current: number, target: number) {
  const difference = target - current;
  return current + Math.atan2(Math.sin(difference), Math.cos(difference));
}

export function smoothStep(progress: number) {
  return progress * progress * (3 - 2 * progress);
}

export function smootherStep(progress: number) {
  return progress ** 3 * (10 + progress * (-15 + 6 * progress));
}

export const orbitStep = .16;
export const orbitLatitudeLimit = 1.45;

export function orbitSensitivity(width: number, height: number) {
  return 3 / Math.max(1, Math.min(width, height));
}
