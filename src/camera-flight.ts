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
  const sideways = new Vector3(1, 0, 0).applyQuaternion(startOrientation);
  sideways.addScaledVector(outward, -sideways.dot(outward)).normalize();
  const bypasses: { distance: number; offset: Vector3; before: number; after: number }[] = [];
  for (const obstacle of obstacles) {
    const offset = new Vector3(...obstacle.position).sub(firstCenter);
    const distance = offset.dot(outward);
    if (distance <= endDistance || distance >= startDistance) continue;
    const away = outward.clone().multiplyScalar(distance).sub(offset);
    const clearance = away.length();
    const safeRadius = obstacle.radius * 1.2;
    if (clearance >= safeRadius) continue;
    const width = obstacle.radius * 2.5;
    bypasses.push({
      distance, offset: (clearance > .0001 ? away : sideways.clone()).setLength(safeRadius - clearance),
      before: Math.min(width, startDistance - distance),
      after: Math.min(width, distance - endDistance),
    });
  }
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
    for (const bypass of bypasses) {
      const delta = distance - bypass.distance;
      const extent = delta >= 0 ? bypass.before : bypass.after;
      if (Math.abs(delta) < extent) {
        position.addScaledVector(bypass.offset, 1 - smoothStep(Math.abs(delta) / extent));
      }
    }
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

export function createPlanetDepartureFlight(
  start: FlightPose, end: FlightPose, departureCenter: Vec3 | undefined, handoffDistance: number,
) {
  const position = new Vector3();
  const target = new Vector3();
  const closeDistance = position.set(...start.position).distanceTo(target.set(...start.target));
  const relayDistance = Math.max(closeDistance, handoffDistance);

  function fromBody(distance: number, offset: Vec3 = [0, 0, 0]): FlightPose {
    const [x, y, z] = start.target;
    const center: Vec3 = [x + offset[0], y + offset[1], z + offset[2]];
    position.set(...start.position).sub(target.set(x, y, z)).setLength(distance);
    position.add(target.set(...center));
    return { ...start, target: center, position: position.toArray() };
  }

  const travel = createCameraFlight(fromBody(relayDistance), end, departureCenter, false);
  const zoomFraction = .52;
  const travelFraction = 1 - zoomFraction;

  return (destination: FlightPose, time: number, anchorOffset: Vec3): FlightPose => {
    if (time <= 0) return start;
    if (time >= 1) return destination;
    if (time > zoomFraction) return travel(destination, (time - zoomFraction) / travelFraction, anchorOffset);
    return fromBody(logarithmicMix(closeDistance, relayDistance, smoothStep(time / zoomFraction)), anchorOffset);
  };
}

export function createCameraFlight(start: FlightPose, firstEnd: FlightPose, departureCenter: Vec3 | undefined, arriveRadially: boolean) {
  const origin = new Vector3(...start.position);
  const initialDistance = origin.distanceTo(new Vector3(...start.target));
  const departureDirection = departureCenter ? origin.clone().sub(new Vector3(...departureCenter)).normalize() : undefined;
  const endPosition = new Vector3(...firstEnd.position);
  const span = origin.distanceTo(endPosition);
  const finalDistance = endPosition.distanceTo(new Vector3(...firstEnd.target));
  const exponent = Math.min(10, Math.log1p(span / Math.min(initialDistance, finalDistance)));
  const startOrientation = cameraOrientation(start);
  const endOrientation = cameraOrientation(firstEnd);
  const startPosition = new Vector3();
  const departure = new Vector3();
  const arrival = new Vector3();
  const destination = new Vector3();
  const chord = new Vector3();
  const position = new Vector3();
  const forward = new Vector3();
  const up = new Vector3();
  const rotation = new Quaternion();

  return (end: FlightPose, time: number, anchorOffset: Vec3): FlightPose => {
    if (time >= 1) return end;
    if (time <= 0 && anchorOffset.every(component => component === 0)) return start;
    const easedTime = smoothStep(time);
    const edge = Math.min(easedTime, 1 - easedTime) * 2;
    // Allocate screen time to the two close approaches across AU-scale distances.
    const distanceProgress = exponent > .001 ? Math.expm1(edge * exponent) / Math.expm1(exponent) / 2 : edge / 2;
    const t = easedTime < .5 ? distanceProgress : 1 - distanceProgress;
    const remaining = 1 - t;
    startPosition.set(...anchorOffset).add(origin);
    endPosition.set(...end.position);
    destination.set(...end.target);
    chord.subVectors(endPosition, startPosition);
    if (departureDirection) {
      departure.copy(startPosition).addScaledVector(departureDirection, span * .26);
    } else {
      departure.copy(startPosition).addScaledVector(chord, .25);
    }
    if (arriveRadially) {
      arrival.subVectors(endPosition, destination).normalize().multiplyScalar(span * .26).add(endPosition);
    } else {
      arrival.copy(endPosition).addScaledVector(chord, -.25);
    }
    position.copy(startPosition).multiplyScalar(remaining ** 3)
      .addScaledVector(departure, 3 * remaining ** 2 * t)
      .addScaledVector(arrival, 3 * remaining * t ** 2)
      .addScaledVector(endPosition, t ** 3);
    // The arc lifts the middle of the flight above the orbital plane while the
    // end tangents carry the camera radially clear of the two nearby globes.
    const lift = departureDirection && arriveRadially ? .32 : .1;
    position.y += span * lift * 16 * t ** 2 * remaining ** 2;

    // Follow one continuous rotation between the viewpoints. A look-at recalculated
    // from the passing destination can reverse as the camera travels past it.
    rotation.slerpQuaternions(startOrientation, endOrientation, easedTime);
    forward.set(0, 0, -1).applyQuaternion(rotation);
    up.set(0, 1, 0).applyQuaternion(rotation);
    const lookDistance = Math.max(1, position.distanceTo(destination));
    destination.copy(position).addScaledVector(forward, lookDistance);
    return {
      position: position.toArray(), target: destination.toArray(), up: up.toArray(),
      near: logarithmicMix(start.near, end.near, t),
      far: Math.max(start.far, end.far),
      exposure: logarithmicMix(start.exposure, end.exposure, t),
    };
  };
}
