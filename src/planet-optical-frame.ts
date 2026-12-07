import { Matrix3, Matrix4, Vector3, type Camera, type Group } from 'three';
import type { SceneLight } from './space-scene';

interface OpticalFrame {
  solarCount: { value: number };
  sunDirection: { value: Vector3[] };
  sunlight: { value: Vector3[] };
  solarAngularRadius: { value: number[] };
  viewToBody: { value: Matrix3 };
}

export function createPlanetOpticalFrame() {
  const bodyRotation = new Matrix3();
  const bodyRotation4 = new Matrix4();
  const lastOrientation = [NaN, NaN, NaN, NaN];
  const worldSunDirections = [new Vector3(), new Vector3()];
  const previousLightInputs = new Float64Array(2 * 11).fill(NaN);
  const lightInputs = new Float64Array(11);

  return {
    reset() { previousLightInputs.fill(NaN); },
    update(group: Group, camera: Camera, cameraToWorld: Matrix3, lights: readonly SceneLight[], optics: OpticalFrame) {
      // Body groups are direct children of the identity scene, with
      // uniform positive scale. Their optical transform is just Rbody^-1
      // * Rcamera; translation and scale cancel in the original formula.
      const q = group.quaternion;
      if (q.x !== lastOrientation[0] || q.y !== lastOrientation[1] || q.z !== lastOrientation[2] || q.w !== lastOrientation[3]) {
        bodyRotation.setFromMatrix4(bodyRotation4.makeRotationFromQuaternion(q)).transpose();
        lastOrientation[0] = q.x; lastOrientation[1] = q.y;
        lastOrientation[2] = q.z; lastOrientation[3] = q.w;
      }
      optics.solarCount.value = lights.length;
      for (let index = 0; index < lights.length; index++) {
        const light = lights[index];
        const p = group.position, l = light.position, color = light.color;
        lightInputs[0] = p.x; lightInputs[1] = p.y; lightInputs[2] = p.z;
        lightInputs[3] = l[0]; lightInputs[4] = l[1]; lightInputs[5] = l[2];
        lightInputs[6] = color[0]; lightInputs[7] = color[1]; lightInputs[8] = color[2];
        lightInputs[9] = light.irradiance; lightInputs[10] = light.radius;
        const offset = index * lightInputs.length;
        let changed = false;
        for (let j = 0; j < lightInputs.length; j++) {
          if (previousLightInputs[offset+j] !== lightInputs[j]) changed = true;
        }
        const direction = worldSunDirections[index];
        if (changed) {
          previousLightInputs.set(lightInputs, offset);
          direction.set(...light.position).sub(p);
          const distance = Math.max(direction.length(), 0.0001);
          optics.sunlight.value[index].set(...light.color).multiplyScalar(light.irradiance / (distance * distance));
          optics.solarAngularRadius.value[index] = Math.max(.0001, Math.asin(Math.min(1, light.radius / distance)));
        }
        optics.sunDirection.value[index].copy(direction).transformDirection(camera.matrixWorldInverse);
      }

      optics.viewToBody.value.multiplyMatrices(bodyRotation, cameraToWorld);
    },
  };
}
