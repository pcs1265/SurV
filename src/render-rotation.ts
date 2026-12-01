import { Euler, Quaternion } from 'three';
import { radiansPerDegree, spinAngle, type CelestialRotation } from './celestial-rotation';

export function createSpinTransform() {
  const angles = new Euler(0, 0, 0, 'YXZ');
  const orientation = new Quaternion();
  const meridian = new Quaternion();
  const reference = new Quaternion();
  return (spin: CelestialRotation, hours: number) => {
    const phase = spinAngle(spin, hours) / 2;
    orientation.setFromEuler(angles.set(
      spin.tiltDegrees * radiansPerDegree, spin.azimuthDegrees * radiansPerDegree, 0, 'YXZ',
    )).multiply(meridian.set(0, Math.sin(phase), 0, Math.cos(phase)));
    if (spin.referencePlane) {
      const { inclinationDegrees, ascendingNodeDegrees } = spin.referencePlane;
      reference.setFromEuler(angles.set(inclinationDegrees * radiansPerDegree, ascendingNodeDegrees * radiansPerDegree, 0, 'YXZ'));
      orientation.premultiply(reference);
    }
    return orientation;
  };
}
