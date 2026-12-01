import { Matrix4, Quaternion, Vector3 } from 'three';
import { nearestAngle, smoothStep } from './camera-motion';
import type { Vec3 } from './space-scene';

export interface FlightPose {
  position: Vec3;
  target: Vec3;
  up?: Vec3;
  near: number;
  far: number;
  exposure: number;
}

const worldUp = new Vector3(0, 1, 0);

function cameraOrientation(pose: FlightPose) {
  const up = pose.up ? new Vector3(...pose.up) : worldUp;
  const basis = new Matrix4().lookAt(new Vector3(...pose.position), new Vector3(...pose.target), up);
  return new Quaternion().setFromRotationMatrix(basis);
}

function logarithmicMix(start: number, end: number, t: number) {
  return start * (end / start) ** t;
}

export function createCenteredFlight(start: FlightPose, firstEnd: FlightPose) {
  const center = new Vector3(...start.target);
  const origin = new Vector3(...start.position).sub(center);
  const destination = new Vector3(...firstEnd.position).sub(center);
  const startDistance = origin.length();
  const endDistance = destination.length();
  const liveDestination = new Vector3();
  const startLongitude = Math.atan2(origin.x, origin.z);
  const endLongitude = nearestAngle(startLongitude, Math.atan2(destination.x, destination.z));
  const startLatitude = Math.asin(origin.y / startDistance);
  const endLatitude = Math.asin(destination.y / endDistance);
  return (end: FlightPose, time: number): FlightPose => {
    if (time <= 0) return start;
    if (time >= 1) return end;
    const t = smoothStep(time);
    const longitude = startLongitude + (endLongitude - startLongitude) * t;
    const latitude = startLatitude + (endLatitude - startLatitude) * t;
    // Both views look at the star. Interpolate the distance as a zoom to keep its apparent growth steady.
    const distance = logarithmicMix(startDistance, liveDestination.set(...end.position).distanceTo(center), t);
    const horizontal = distance * Math.cos(latitude);
    return {
      target: start.target,
      position: [center.x + horizontal * Math.sin(longitude), center.y + distance * Math.sin(latitude),
        center.z + horizontal * Math.cos(longitude)],
      near: logarithmicMix(start.near, end.near, t),
      far: logarithmicMix(start.far, end.far, t),
      exposure: logarithmicMix(start.exposure, end.exposure, t),
    };
  };
}

export function projectedSlope(pose: FlightPose, point: Vec3) {
  const local = new Vector3(...point).sub(new Vector3(...pose.position))
    .applyQuaternion(cameraOrientation(pose).invert());
  if (local.z >= 0) return;
  return { x: local.x / -local.z, y: local.y / local.z };
}

export function orbitUp(longitude: number, latitude: number, roll: number): Vec3 {
  const cosRoll = Math.cos(roll), sinRoll = Math.sin(roll);
  const cosLongitude = Math.cos(longitude), sinLongitude = Math.sin(longitude);
  const sinLatitude = Math.sin(latitude);
  return [
    -sinLongitude * sinLatitude * cosRoll + cosLongitude * sinRoll,
    Math.cos(latitude) * cosRoll,
    cosLongitude * sinLatitude * cosRoll + sinLongitude * sinRoll,
  ];
}

function orbitFraming(outward: Vector3, up: Vector3) {
  const longitude = Math.atan2(-outward.x, outward.z);
  const latitude = Math.atan2(-outward.y, Math.hypot(outward.x, outward.z));
  const aim = outward.clone().negate();
  const upright = new Vector3(...orbitUp(longitude, latitude, 0));
  const roll = Math.atan2(new Vector3().crossVectors(upright, up).dot(aim), upright.dot(up));
  return { longitude, latitude, roll };
}

export function framingFromCamera(start: FlightPose, target: Vec3) {
  const outward = new Vector3(...start.position).sub(new Vector3(...target)).normalize();
  const aim = outward.clone().negate();
  const orientation = cameraOrientation(start);
  const previousAim = new Vector3(0, 0, -1).applyQuaternion(orientation);
  const up = new Vector3(0, 1, 0).applyQuaternion(orientation)
    .applyQuaternion(new Quaternion().setFromUnitVectors(previousAim, aim));
  return orbitFraming(outward, up);
}

export function createDaylightOrbit(pose: FlightPose, starPosition: Vec3) {
  const center = new Vector3(...pose.target);
  const outward = new Vector3(...pose.position).sub(center).normalize();
  const towardStar = new Vector3(...starPosition).sub(center).normalize();
  const phaseAngle = outward.angleTo(towardStar);
  if (phaseAngle <= Math.PI * .42) return;
  // Stop at a gibbous phase, with enough shadow left to show the surface relief.
  const angle = phaseAngle - Math.PI * .28;
  const up = new Vector3(0, 1, 0).applyQuaternion(cameraOrientation(pose));
  const axis = new Vector3().crossVectors(outward, towardStar);
  if (axis.lengthSq() < 1e-8) axis.copy(up);
  axis.normalize();
  const direction = new Vector3();
  const rotatedUp = new Vector3();
  return {
    duration: Math.max(440, angle * 650),
    sample(progress: number) {
      const turn = angle * smoothStep(progress);
      direction.copy(outward).applyAxisAngle(axis, turn);
      rotatedUp.copy(up).applyAxisAngle(axis, turn);
      return orbitFraming(direction, rotatedUp);
    },
  };
}

export function directApproachBlend(time: number) {
  return smoothStep(Math.min(1, time / .58));
}

export interface ApproachObstacle {
  position: Vec3;
  radius: number;
}

function obstacleBypasses(
  origin: Vector3, direction: Vector3, minDistance: number, maxDistance: number,
  orientation: Quaternion, obstacles: readonly ApproachObstacle[],
) {
  const sideways = new Vector3(1, 0, 0).applyQuaternion(orientation);
  sideways.addScaledVector(direction, -sideways.dot(direction));
  if (sideways.lengthSq() < 1e-12) sideways.set(0, 1, 0).applyQuaternion(orientation).cross(direction);
  sideways.normalize();
  const bypasses: { distance: number; offset: Vector3; before: number; after: number }[] = [];
  for (const obstacle of obstacles) {
    const offset = new Vector3(...obstacle.position).sub(origin);
    const distance = offset.dot(direction);
    if (distance <= minDistance || distance >= maxDistance) continue;
    const away = direction.clone().multiplyScalar(distance).sub(offset);
    const clearance = away.length();
    const safeRadius = obstacle.radius * 1.2;
    if (clearance >= safeRadius) continue;
    const width = obstacle.radius * 5;
    bypasses.push({
      distance, offset: (clearance > .0001 ? away : sideways.clone()).setLength(safeRadius - clearance),
      before: Math.min(width, distance - minDistance),
      after: Math.min(width, maxDistance - distance),
    });
  }
  return (position: Vector3, distance: number) => {
    for (const bypass of bypasses) {
      const delta = distance - bypass.distance;
      const extent = delta >= 0 ? bypass.after : bypass.before;
      if (Math.abs(delta) < extent) {
        position.addScaledVector(bypass.offset, 1 - smoothStep(Math.abs(delta) / extent));
      }
    }
  };
}

export function createDirectApproach(
  start: FlightPose, firstEnd: FlightPose, firstTarget: Vec3, obstacles: readonly ApproachObstacle[] = [],
) {
  const origin = new Vector3(...start.position);
  const firstCenter = new Vector3(...firstTarget);
  const outward = origin.clone().sub(firstCenter);
  const startDistance = outward.length();
  outward.normalize();
  const startOrientation = cameraOrientation(start);
  const endDistance = new Vector3(...firstEnd.position).distanceTo(new Vector3(...firstEnd.target));
  const avoidObstacles = obstacleBypasses(firstCenter, outward, endDistance, startDistance, startOrientation, obstacles);
  const endOrientation = cameraOrientation(firstEnd);
  const rotation = new Quaternion();
  const position = new Vector3();
  const target = new Vector3();
  const forward = new Vector3();
  const up = new Vector3();

  return (end: FlightPose, time: number): FlightPose => {
    if (time <= 0) return start;
    if (time >= 1) return end;
    const t = smoothStep(time);
    target.set(...end.target);
    const distance = logarithmicMix(startDistance, position.set(...end.position).distanceTo(target), t);
    // Travel on the original line of sight while following the planet's orbital motion.
    position.copy(target).addScaledVector(outward, distance);
    avoidObstacles(position, distance);
    rotation.slerpQuaternions(startOrientation, endOrientation, directApproachBlend(time));
    forward.set(0, 0, -1).applyQuaternion(rotation);
    up.set(0, 1, 0).applyQuaternion(rotation);
    return {
      position: position.toArray(), target: target.copy(position).addScaledVector(forward, distance).toArray(), up: up.toArray(),
      near: logarithmicMix(start.near, end.near, t),
      far: logarithmicMix(start.far, end.far, t),
      exposure: logarithmicMix(start.exposure, end.exposure, t),
    };
  };
}

export function mapReturnBlend(time: number) {
  return smoothStep(Math.max(0, (time - .4) / .6));
}

export function createCameraTransfer(
  start: FlightPose, firstEnd: FlightPose, departureCenter: Vec3 | undefined,
  obstacles: readonly ApproachObstacle[], destinationKind: 'map' | 'body',
) {
  const origin = new Vector3(...start.position);
  const destination = new Vector3(...firstEnd.position);
  const center = new Vector3(...(departureCenter ?? start.target));
  const outward = origin.clone().sub(center);
  const closeDistance = Math.max(1, outward.length());
  outward.normalize();
  const startOrientation = cameraOrientation(start);
  const endOrientation = cameraOrientation(firstEnd);
  const direction = destination.clone().sub(center);
  const destinationDistance = direction.length();
  direction.normalize();

  // If the map is behind the globe, make enough room for an outward chord.
  const needsBypass = departureCenter && direction.dot(outward) * destinationDistance < closeDistance
    && destinationDistance > closeDistance * 4;
  const exitDistance = needsBypass ? Math.min(closeDistance * 10, destinationDistance * .25) : closeDistance;
  const turn = needsBypass ? outward.angleTo(direction) - Math.acos(1.5 * exitDistance / destinationDistance) : 0;
  const axis = new Vector3().crossVectors(outward, direction);
  if (axis.lengthSq() < 1e-12) {
    axis.set(0, 1, 0).applyQuaternion(startOrientation);
    axis.addScaledVector(outward, -axis.dot(outward));
    if (axis.lengthSq() < 1e-12) axis.set(1, 0, 0).applyQuaternion(startOrientation).cross(outward);
  }
  axis.normalize();
  const departure = needsBypass
    ? outward.clone().applyAxisAngle(axis, turn).multiplyScalar(exitDistance).add(center) : origin;
  const arcLength = exitDistance - closeDistance;
  const endDistance = new Vector3(...firstEnd.position).distanceTo(new Vector3(...firstEnd.target));
  const chord = destination.clone().sub(departure);
  const chordLength = chord.length();
  const avoidObstacles = obstacleBypasses(departure, chord.normalize(), 0, chordLength, startOrientation, obstacles);

  const position = new Vector3();
  const startPosition = new Vector3();
  const offset = new Vector3();
  const target = new Vector3();
  const radialArrival = new Vector3();
  const forward = new Vector3();
  const up = new Vector3();
  const rotation = new Quaternion();

  return (end: FlightPose, time: number, anchorOffset: Vec3): FlightPose => {
    if (time <= 0) return start;
    if (time >= 1) return end;
    const t = smoothStep(time);
    offset.set(...anchorOffset);
    startPosition.copy(departure).add(offset);
    destination.set(...end.position);
    const span = startPosition.distanceTo(destination);
    const pathLength = arcLength + span;
    let travel = Math.expm1(Math.log1p(pathLength / closeDistance) * t) * closeDistance;
    if (destinationKind === 'body') {
      // Reserve screen time for both close views by interpolating the ratio
      // of the distances from each end of the flight.
      const ratio = logarithmicMix(closeDistance / (pathLength + endDistance), (pathLength + closeDistance) / endDistance, t);
      travel = (ratio * (pathLength + endDistance) - closeDistance) / (1 + ratio);
    }
    if (travel < arcLength) {
      position.copy(outward).applyAxisAngle(axis, turn * smoothStep(travel / arcLength))
        .multiplyScalar(closeDistance + travel).add(center).add(offset);
    } else {
      const fraction = span > 0 ? (travel - arcLength) / span : 1;
      position.lerpVectors(startPosition, destination, fraction);
      if (destinationKind === 'body' && fraction > .5) {
        // Rejoin the final line of sight before the new globe grows in frame.
        radialArrival.subVectors(destination, target.set(...end.target)).setLength(span * (1 - fraction));
        radialArrival.add(destination);
        position.lerp(radialArrival, smoothStep(Math.min(1, (fraction - .5) / .4)));
      }
      avoidObstacles(position, fraction * chordLength);
    }

    // Hold the departure view while the globe shrinks. Finish pointing at
    // another body before the close approach, or align as the map fades in.
    const aimProgress = destinationKind === 'map' ? mapReturnBlend(time)
      : smoothStep(Math.max(0, Math.min(1, (time - .3) / .4)));
    rotation.slerpQuaternions(startOrientation, endOrientation, aimProgress);
    forward.set(0, 0, -1).applyQuaternion(rotation);
    up.set(0, 1, 0).applyQuaternion(rotation);
    const lookDistance = Math.max(1, position.distanceTo(target.copy(center).add(offset)));
    return {
      position: position.toArray(), target: target.copy(position).addScaledVector(forward, lookDistance).toArray(), up: up.toArray(),
      near: logarithmicMix(start.near, end.near, t),
      far: Math.max(start.far, end.far),
      exposure: logarithmicMix(start.exposure, end.exposure, t),
    };
  };
}
