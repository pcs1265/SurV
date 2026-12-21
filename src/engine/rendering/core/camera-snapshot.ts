import type { SpaceCamera } from '../../../space-scene';
import { snapshotSpaceCamera } from '../../../space-camera-cache';

// The extraction boundary owns all camera values, not mutable UI or
// controller state. A future ship controller can supply the same camera.
export function extractCameraSnapshot(camera:SpaceCamera):SpaceCamera {
  const snapshot=snapshotSpaceCamera(camera);
  Object.freeze(snapshot.position);Object.freeze(snapshot.target);
  if(snapshot.up)Object.freeze(snapshot.up);
  if(snapshot.projection==='perspective'){
    if(snapshot.center)Object.freeze(snapshot.center);
  }else Object.freeze(snapshot.bounds);
  return Object.freeze(snapshot);
}
