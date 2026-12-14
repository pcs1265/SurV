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
    center: view.projection === 'perspective' ? view.center : [
      -view.bounds.left / (view.bounds.right - view.bounds.left),
      view.bounds.top / (view.bounds.top - view.bounds.bottom),
    ],
  };
}

export function sampleScaleFlight(start: GalaxyFrame, system: Vec3, end: SpaceCamera, progress: number) {
  if (progress >= 1 || end.projection !== 'perspective') return { view: end, drawSystem: true };
  const from = new Vector3(...start.position).sub(new Vector3(...system)).multiplyScalar(lightYearInSceneUnits);
  const target = new Vector3(...end.target);
  const initial = from.clone().sub(target);
  const final = new Vector3(...end.position).sub(target);
  const startDistance = Math.max(1e-6, initial.length()), endDistance = final.length();
  const travel = smootherStep(progress);
  const distance = startDistance * (endDistance / startDistance) ** travel;
  const turn = smootherStep(Math.min(1, progress / .66));
  const basis = new Matrix4();
  const startAim = new Quaternion().setFromRotationMatrix(
    basis.lookAt(new Vector3(), new Vector3(...start.forward), new Vector3(...start.up)),
  );
  const arrival = new Quaternion().setFromRotationMatrix(
    basis.lookAt(final, new Vector3(), end.up ? new Vector3(...end.up) : upright),
  );
  // Turn once between fixed camera frames. Interpolate the system bearing
  // in camera space so crossing a pole cannot flip the horizon.
  const bearing = initial.normalize().applyQuaternion(startAim.clone().invert());
  if (!bearing.lengthSq()) bearing.set(0, 0, 1);
  const arc = new Quaternion().setFromUnitVectors(bearing, new Vector3(0, 0, 1));
  const look = startAim.slerp(arrival, turn);
  const position = bearing.applyQuaternion(new Quaternion().slerp(arc, turn))
    .applyQuaternion(look).multiplyScalar(distance).add(target);
  const direction = forward.clone().applyQuaternion(look);
  const offset = Math.max(0, distance - endDistance);
  const [fromX, fromY] = start.center ?? [.5, .5];
  const [toX, toY] = end.center ?? [.5, .5];
  const center = [fromX + (toX - fromX) * turn, fromY + (toY - fromY) * turn] as const;
  const view: SpaceCamera = {
    ...end, position: position.toArray(),
    target: position.clone().addScaledVector(direction, distance).toArray(),
    up: upright.clone().applyQuaternion(look).toArray(),
    verticalFov: start.verticalFov + (end.verticalFov - start.verticalFov) * turn,
    center,
    // A translated destination near plane cuts away everything between
    // the arriving observer and a close target. Enclose the system on
    // both sides, tightening near again outside its depth range.
    near: Math.max(end.near, offset - end.far, offset * .001), far: end.far + offset,
  };
  const { width, height } = start;
  const sky = systemGalaxyFrame(view, system, width, height);
  // Keep the marker in local units, sharing the resolved sky orientation.
  const marker = galaxyProjection({ ...sky, position: view.position })([0, 0, 0]);
  const focal = galaxyFocalLength(height, view.verticalFov);
  const drawSystem = turn === 1 && distance < end.far * 75;
  return { view, drawSystem, marker, focal, sky };
}
