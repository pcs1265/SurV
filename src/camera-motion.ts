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
