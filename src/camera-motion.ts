import type { Vec3 } from './space-scene';

export function cameraBlend(elapsed: number) {
  return -Math.expm1(-Math.min(65, elapsed) / 36);
}

export function cameraEasing(duration: number) {
  let time = 0;
  return (elapsed: number) => {
    time = Math.min(duration, time + Math.min(65, elapsed));
    return smootherStep(time / duration);
  };
}

export function approach(current: number, target: number, blend: number, tolerance = .00008) {
  const remaining = (current - target) * (1 - blend);
  return Math.abs(remaining) <= tolerance ? target : target + remaining;
}

interface OrbitAngles {
  longitude: number;
  latitude: number;
}

export function approachOrbit(current: OrbitAngles, goal: OrbitAngles, blend: number) {
  return {
    longitude: approach(current.longitude, goal.longitude, blend),
    latitude: approach(current.latitude, goal.latitude, blend),
  };
}

export function approachMap<T extends OrbitAngles & { zoom: number; pivot: Vec3 }>(
  current: T, goal: T, blend: number, overviewDistance: number,
): T {
  if (blend === 1) return goal;
  const { longitude, latitude } = approachOrbit(current, goal, blend);
  const distance = 1 / goal.zoom;
  const relativeOffset = Math.hypot(
    current.pivot[0] - goal.pivot[0], current.pivot[1] - goal.pivot[1], current.pivot[2] - goal.pivot[2],
  ) / overviewDistance;
  const dolly = Math.abs(1 / current.zoom - distance);
  const settled = Math.max(relativeOffset, dolly) * (1 - blend) <= distance * .00008;
  if (longitude === goal.longitude && latitude === goal.latitude && settled) return goal;
  // Dolly distance and pivot use the same blend to hold the zoom anchor on its depth plane.
  const pivot: Vec3 = settled ? goal.pivot : [
    approach(current.pivot[0], goal.pivot[0], blend, 0),
    approach(current.pivot[1], goal.pivot[1], blend, 0),
    approach(current.pivot[2], goal.pivot[2], blend, 0),
  ];
  const zoom = settled ? goal.zoom : 1 / approach(1 / current.zoom, distance, blend, 0);
  return { ...goal, longitude, latitude, pivot, zoom };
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
