import { Matrix4, Quaternion, Vector3 } from 'three';
import { smoothStep } from './camera-motion';
import type { Vec3 } from './space-scene';

export interface FlightPose {
  position: Vec3;
  target: Vec3;
  up?: Vec3;
  near: number;
  far: number;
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
  const orientation = cameraOrientation(start);
  if (!outward.lengthSq()) outward.set(0, 0, 1).applyQuaternion(orientation);
  const aim = outward.clone().negate();
  const previousAim = new Vector3(0, 0, -1).applyQuaternion(orientation);
  const up = new Vector3(0, 1, 0).applyQuaternion(orientation);
  const turn = new Quaternion().setFromUnitVectors(previousAim, aim);
  // At a U-turn, use the existing screen vertical to avoid an arbitrary roll.
  const alignment = previousAim.dot(aim);
  if (alignment < -.98) {
    const horizontalTurn = new Quaternion().setFromAxisAngle(up, Math.PI);
    const reversal = new Quaternion().setFromUnitVectors(previousAim.negate(), aim).multiply(horizontalTurn);
    turn.slerp(reversal, smoothStep(Math.min(1, (-.98 - alignment) / .019)));
  }
  return orbitFraming(outward, up.applyQuaternion(turn));
}

interface Sphere {
  position: Vec3;
  radius: number;
}

export interface FlightHistory {
  pose: FlightPose;
  delta: number;
}

function planClearance(origin: Vector3, destination: Vector3, orientation: Quaternion, bodies: readonly Sphere[]) {
  const axis = destination.clone().sub(origin);
  const length = axis.length();
  axis.normalize();
  const right = new Vector3(1, 0, 0).applyQuaternion(orientation);
  right.addScaledVector(axis, -right.dot(axis));
  if (right.lengthSq() < 1e-10) right.set(0, 1, 0).applyQuaternion(orientation).cross(axis);
  right.normalize();

  const bends: { along: number; normal: Vector3; radius: number; gap: number }[] = [];
  for (const body of bodies) {
    const relative = new Vector3(...body.position).sub(origin);
    const along = relative.dot(axis);
    if (along <= 0 || along >= length) continue;
    const normal = axis.clone().multiplyScalar(along).sub(relative);
    const gap = normal.length();
    const radius = Math.min(body.radius * 1.16, relative.length(), destination.distanceTo(new Vector3(...body.position)));
    if (gap >= radius) continue;
    if (gap < radius * 1e-8) normal.copy(right);
    bends.push({ along, normal: normal.normalize(), radius, gap });
  }
  return (position: Vector3, fraction: number) => {
    for (const { along, normal, radius, gap } of bends) {
      const delta = fraction * length - along;
      const extent = Math.min(radius * 5, delta < 0 ? along : length - along);
      let x = Math.abs(delta) / extent;
      if (x >= 1) continue;
      // A short runway next to a surface needs a steeper, elliptical exit.
      // Farther away the curve joins the unobstructed line with zero slope.
      if (extent < 3 * radius) {
        // Ease the axial coordinate at the tip of the ellipse, where a
        // linear advance would produce an unbounded sideways velocity.
        const extra = x * x * (1 - x);
        position.addScaledVector(axis, Math.sign(delta) * extent * extra);
        x += extra;
      }
      const height = extent < 3 * radius
        ? Math.sqrt(radius ** 2 * (1 - x * x) + gap ** 2 * x * x) - gap
        : (radius - gap) * (1 - smoothStep(x));
      position.addScaledVector(normal, height);
    }
  };
}

export function createCameraTransfer(
  start: FlightPose, firstEnd: FlightPose, departureCenter: Vec3 | undefined,
  bodies: readonly Sphere[], history?: FlightHistory,
) {
  const origin = new Vector3(...start.position);
  const destination = new Vector3(...firstEnd.position);
  const length = origin.distanceTo(destination);
  const from = cameraOrientation(start);
  const to = cameraOrientation(firstEnd);
  const clear = planClearance(origin, destination, from, bodies);
  // A redirected flight can be in empty space. Its synthetic look-at point
  // has no physical scale, so use the distance to nearby scenery instead.
  const startScale = Math.max(1e-6, departureCenter
    ? origin.distanceTo(new Vector3(...departureCenter))
    : bodies.length ? Math.min(...bodies.map(body => origin.distanceTo(new Vector3(...body.position))))
      : origin.distanceTo(new Vector3(...start.target)));
  const endScale = Math.max(1e-6, destination.distanceTo(new Vector3(...firstEnd.target)));
  const stops = Math.log1p(length / startScale) + Math.log1p(length / endScale);
  const angle = from.angleTo(to);
  const duration = Math.min(2650, 480 + 89 * stops + 250 * angle);
  const turnDuration = Math.min(duration, 620 + angle * 275);
  const drift = new Vector3();
  const spin = new Quaternion();
  // Integrate a decaying velocity over the first quarter second. Cap the
  // displacement when redirecting from cruise speed to a nearby object.
  const coast = Math.min(260, duration * .35);
  if (history && history.delta > 0 && history.delta <= 100) {
    const gain = coast / (3 * history.delta);
    drift.subVectors(origin, new Vector3(...history.pose.position)).multiplyScalar(gain)
      .clampLength(0, Math.min(startScale * .32, length * .16));
    const previous = cameraOrientation(history.pose);
    const step = previous.angleTo(from);
    if (step > 1e-8) spin.slerp(from.clone().multiply(previous.invert()), Math.min(gain, .28 / step));
  }

  const position = new Vector3(), rotation = new Quaternion(), aim = new Quaternion(), shift = new Vector3();
  const forward = new Vector3(), up = new Vector3(), local = new Vector3();
  function sample(end: FlightPose, time: number, anchorOffset: Vec3, scenery = bodies): FlightPose {
    if (time <= 0) return start;
    if (time >= 1) return end;
    const t = smoothStep(time);
    // Interpolate the distance ratio so apparent speed stays gentle at
    // both ends, even for a small moon and a very distant star.
    const growth = Math.expm1(stops * t);
    const ratio = startScale / (length + endScale) * (1 + growth);
    const fraction = length ? startScale * growth / ((1 + ratio) * length) : t;
    const momentum = 1 - Math.max(0, 1 - time * duration / coast) ** 3;
    position.copy(origin).add(shift.set(...anchorOffset)).addScaledVector(drift, momentum)
      .lerp(destination.set(...end.position), fraction);
    clear(position, fraction);
    // Moving bodies and residual momentum can shift the planned clearance.
    for (const body of scenery) {
      local.set(...body.position);
      const limit = Math.min(body.radius * 1.04, origin.distanceTo(local), destination.distanceTo(local));
      if (position.distanceToSquared(local) < limit * limit) {
        position.sub(local);
        if (!position.lengthSq()) position.subVectors(origin, local);
        position.setLength(limit).add(local);
      }
    }

    const turn = smoothStep(Math.min(1, time * duration / turnDuration));
    rotation.identity().slerp(spin, momentum * (1 - turn))
      .multiply(aim.slerpQuaternions(from, to, turn));
    forward.set(0, 0, -1).applyQuaternion(rotation).multiplyScalar(logarithmicMix(startScale, endScale, t));
    up.set(0, 1, 0).applyQuaternion(rotation);
    return {
      position: position.toArray(), target: forward.add(position).toArray(), up: up.toArray(),
      near: logarithmicMix(start.near, end.near, t), far: logarithmicMix(start.far, end.far, t),
    };
  }
  return { duration, sample };
}
