import { Matrix4, Quaternion, Vector3 } from 'three';
import { smootherStep } from './camera-motion';
import { galaxyFocalLength, galaxyProjection, type GalaxyFrame } from './galaxy-camera';
import type { SpaceCamera, Vec3 } from './space-scene';
import { earthRadiusKm } from './stellar-system';

const lightYearInSceneUnits = 9_460_730_472_580.8 / earthRadiusKm;
const upright = new Vector3(0, 1, 0);
const forward = new Vector3(0, 0, -1);

export function systemGalaxyFrame(view: SpaceCamera, system: Vec3, width: number, height: number, includeLocalOffset = true): GalaxyFrame {
  const direction = new Vector3(...view.target).sub(new Vector3(...view.position)).normalize();
  const right = new Vector3().crossVectors(direction, view.up ? new Vector3(...view.up) : upright).normalize();
  const up = right.cross(direction);
  return {
    width, height,
    position: includeLocalOffset ? [
      system[0] + view.position[0] / lightYearInSceneUnits,
      system[1] + view.position[1] / lightYearInSceneUnits,
      system[2] + view.position[2] / lightYearInSceneUnits,
    ] : system,
    forward: direction.toArray(), up: up.toArray(),
    verticalFov: view.projection === 'perspective' ? view.verticalFov : 48,
    center: view.projection === 'perspective' ? view.center : undefined,
  };
}

function projectSystem(view: SpaceCamera, width: number, height: number) {
  // Project in local units so the center stays precise even at observation distances.
  const frame = systemGalaxyFrame(view, [0, 0, 0], width, height);
  return galaxyProjection({ ...frame, position: view.position })([0, 0, 0]);
}

export function sampleScaleFlight(start: GalaxyFrame, system: Vec3, end: SpaceCamera, progress: number) {
  if (progress >= 1 || end.projection !== 'perspective') return { view: end, drawSystem: true };
  const from = new Vector3(...start.position).sub(new Vector3(...system)).multiplyScalar(lightYearInSceneUnits);
  const target = new Vector3(...end.target);
  const initial = from.clone().sub(target);
  const final = new Vector3(...end.position).sub(target);
  const startDistance = initial.length(), endDistance = final.length();
  const travel = smootherStep(progress);
  const distance = startDistance * (endDistance / startDistance) ** travel;
  const turn = smootherStep(Math.min(1, progress / .66));
  const arc = new Quaternion().setFromUnitVectors(initial.normalize(), final.normalize());
  const radial = initial.applyQuaternion(new Quaternion().slerp(arc, turn));
  const position = radial.multiplyScalar(distance).add(target);

  const basis = new Matrix4();
  const startAim = new Quaternion().setFromRotationMatrix(
    basis.lookAt(new Vector3(), new Vector3(...start.forward), new Vector3(...start.up)),
  );
  const arrival = new Quaternion().setFromRotationMatrix(
    basis.lookAt(position, target, end.up ? new Vector3(...end.up) : upright),
  );
  const look = startAim.slerp(arrival, turn);
  const direction = forward.clone().applyQuaternion(look);
  const offset = Math.max(0, distance - endDistance);
  const [fromX, fromY] = start.center ?? [.5, .5];
  const [toX, toY] = end.center ?? [.5, .5];
  const center = [fromX + (toX - fromX) * turn, fromY + (toY - fromY) * turn] as const;
  let view: SpaceCamera = {
    ...end, position: position.toArray(),
    target: position.clone().addScaledVector(direction, distance).toArray(),
    up: upright.clone().applyQuaternion(look).toArray(),
    verticalFov: start.verticalFov + (end.verticalFov - start.verticalFov) * turn,
    center,
    near: end.near + offset, far: end.far + offset,
  };
  const { width, height } = start;
  const departure = galaxyProjection(start)(system);
  const arrivalPoint = projectSystem(end, width, height);
  let marker = projectSystem(view, width, height);
  if (departure && arrivalPoint && marker) {
    // Move the destination across the screen independently of the changing lens and camera aim.
    const x = departure.x + (arrivalPoint.x - departure.x) * turn;
    const y = departure.y + (arrivalPoint.y - departure.y) * turn;
    view = { ...view, center: [center[0] + (x - marker.x) / width, center[1] + (y - marker.y) / height] };
    marker = { ...marker, x, y };
  }
  const focal = galaxyFocalLength(height, view.verticalFov);
  const drawSystem = turn === 1 && distance < end.far * 75;
  return { view, drawSystem, marker, focal };
}
