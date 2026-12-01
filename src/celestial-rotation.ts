export interface CelestialRotation {
  // In the reference plane, tilt is measured from +Y and azimuth from +Z toward +X.
  tiltDegrees: number;
  azimuthDegrees: number;
  primeMeridianDegrees: number;
  periodHours: number;
  referencePlane?: ReferencePlane;
}

export interface ReferencePlane {
  inclinationDegrees: number;
  ascendingNodeDegrees: number;
}

export const radiansPerDegree = Math.PI / 180;

export function spinAngle(rotation: CelestialRotation, elapsedHours: number) {
  return rotation.primeMeridianDegrees * radiansPerDegree
    + (elapsedHours % rotation.periodHours) / rotation.periodHours * 2 * Math.PI;
}
