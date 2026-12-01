import { Camera, Matrix3, Matrix4, Mesh, PerspectiveCamera, PlaneGeometry, Quaternion, Scene, ShaderMaterial, Vector3, Vector4 } from 'three';
import type { SceneLight } from './space-scene';
import { createSpinTransform } from './render-rotation';

const skyDistance = 40;
const diskOverscan = 2;

export function createEmissiveStar(world: Scene, sky: Scene) {
  const geometry = new PlaneGeometry(2, 2);
  const emission = new Vector3();
  const diskToStar = new Matrix3();
  const spinTransform = createSpinTransform();
  const orientation = new Quaternion();
  const matrix = new Matrix4();
  const material = new ShaderMaterial({
    uniforms: {
      emission: { value: emission }, diskToStar: { value: diskToStar },
      limbDarkening: { value: .45 }, surfaceContrast: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 diskPoint;
      void main() {
        diskPoint = position.xy;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 emission;
      uniform mat3 diskToStar;
      uniform float limbDarkening;
      uniform float surfaceContrast;
      varying vec2 diskPoint;
      void main() {
        vec2 point = diskPoint * ${diskOverscan.toFixed(1)};
        float radius = length(point);
        float edge = max(fwidth(radius) * 0.72, 0.0001);
        float disk = 1.0 - smoothstep(1.0 - edge, 1.0 + edge, radius);
        float cosine = sqrt(max(0.0, 1.0 - radius * radius));
        vec3 body = diskToStar * vec3(point, cosine);
        float cells = sin(dot(body, vec3(17.0, 33.0, 9.0)))
          * sin(dot(body, vec3(-28.0, 7.0, 21.0))) * sin(dot(body, vec3(11.0, -18.0, 37.0)));
        float detail = 1.0 - smoothstep(0.025, 0.12, edge);
        float brightness = (1.0 - limbDarkening * (1.0 - cosine))
          * (1.0 + surfaceContrast * cells * detail);
        vec3 surface = pow(1.0 - exp(-emission * brightness * 0.24), vec3(1.0 / 2.2));
        gl_FragColor = vec4(surface, disk);
      }
    `,
    transparent: true,
    depthWrite: false,
  });
  const disk = new Mesh(geometry, material);
  const position = new Vector3();
  const offset = new Vector3();
  const viewPosition = new Vector3();
  const skyOrigin = new Vector3();
  const screenBounds = new Vector4();

  return {
    emission,
    update(light: SceneLight | undefined, camera: Camera, skyCamera: PerspectiveCamera, elapsedHours: number, exposure: number) {
      disk.visible = Boolean(light && light.radius > 0 && light.irradiance > 0);
      if (!light || !disk.visible) return;
      position.set(...light.position);
      offset.subVectors(position, camera.position);
      const distance = offset.length();
      if (distance <= light.radius) {
        disk.visible = false;
        return;
      }

      // The same sphere's angular radius sets the disk size in either pass.
      const angularScale = light.radius / Math.sqrt(distance * distance - light.radius * light.radius);
      const depth = -viewPosition.copy(position).applyMatrix4(camera.matrixWorldInverse).z;
      const inWorld = camera instanceof PerspectiveCamera && depth >= camera.near && depth <= camera.far;
      const scene = inWorld ? world : sky;
      if (disk.parent !== scene) scene.add(disk);
      disk.renderOrder = inWorld ? 0 : 1;
      disk.position.copy(inWorld ? position : offset.setLength(skyDistance));
      disk.scale.setScalar(angularScale * (inWorld ? distance : skyDistance) * diskOverscan);
      disk.lookAt(inWorld ? camera.position : skyOrigin);
      const photosphere = light.photosphere;
      material.uniforms.limbDarkening.value = photosphere?.limbDarkening ?? .45;
      material.uniforms.surfaceContrast.value = photosphere?.surfaceContrast ?? 0;
      if (photosphere) {
        orientation.copy(spinTransform(photosphere.spin, elapsedHours)).invert().multiply(disk.quaternion);
        diskToStar.setFromMatrix4(matrix.makeRotationFromQuaternion(orientation));
      }

      // Surface radiance stays constant with distance. Angular size controls total image energy.
      const radiance = 1.9 * Math.log1p(exposure * light.irradiance / (light.radius * light.radius));
      emission.set(...light.color).clampScalar(0, Infinity).multiplyScalar(radiance);

      const displayCamera = inWorld ? camera : skyCamera;
      viewPosition.copy(disk.position).applyMatrix4(displayCamera.matrixWorldInverse);
      if (viewPosition.z >= 0) return;
      const projection = displayCamera.projectionMatrix;
      const scale = disk.scale.x / -viewPosition.z;
      const radiusX = projection.elements[0] * scale;
      const radiusY = projection.elements[5] * scale;
      viewPosition.applyMatrix4(projection);
      if (Math.abs(viewPosition.x) >= 1 + radiusX || Math.abs(viewPosition.y) >= 1 + radiusY) return;
      return screenBounds.set((viewPosition.x + 1) / 2, (viewPosition.y + 1) / 2, radiusX / 2, radiusY / 2);
    },
    dispose() {
      disk.removeFromParent();
      geometry.dispose();
      material.dispose();
    },
  };
}
