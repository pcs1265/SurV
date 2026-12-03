import { Camera, Matrix3, Matrix4, Mesh, PerspectiveCamera, PlaneGeometry, Quaternion, Scene, ShaderMaterial, Vector3, Vector4 } from 'three';
import type { SceneLight } from './space-scene';
import { createSpinTransform } from './render-rotation';

const skyDistance = 40;
const diskOverscan = 2;

export function createEmissiveStar(world: Scene, sky: Scene, radianceScale: { value: number }) {
  const geometry = new PlaneGeometry(2, 2);
  const emission = new Vector3();
  const diskToStar = new Matrix3();
  const spinTransform = createSpinTransform();
  const orientation = new Quaternion();
  const matrix = new Matrix4();
  const material = new ShaderMaterial({
    uniforms: {
      emission: { value: emission }, diskToStar: { value: diskToStar }, radianceScale,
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
      uniform float radianceScale;
      uniform mat3 diskToStar;
      uniform float limbDarkening;
      uniform float surfaceContrast;
      varying vec2 diskPoint;
      vec3 cellHash(vec3 cell) {
        vec3 h = fract(cell * vec3(0.1031, 0.1030, 0.0973));
        h += dot(h, h.yxz + 33.33);
        return fract((h.xxy + h.yzz) * h.zyx);
      }

      float surfaceVariation(vec3 point) {
        vec3 cell = floor(point);
        vec3 t = smoothstep(vec3(0.0), vec3(1.0), fract(point));
        float lower = mix(
          mix(cellHash(cell).x, cellHash(cell + vec3(1, 0, 0)).x, t.x),
          mix(cellHash(cell + vec3(0, 1, 0)).x, cellHash(cell + vec3(1, 1, 0)).x, t.x), t.y);
        float upper = mix(
          mix(cellHash(cell + vec3(0, 0, 1)).x, cellHash(cell + vec3(1, 0, 1)).x, t.x),
          mix(cellHash(cell + vec3(0, 1, 1)).x, cellHash(cell + vec3(1, 1, 1)).x, t.x), t.y);
        return mix(lower, upper, t.z) - 0.5;
      }

      float granulation(vec3 point) {
        vec3 cell = floor(point);
        vec3 local = fract(point);
        vec3 randomCenter = cellHash(cell);
        vec3 centerOffset = mix(vec3(0.12), vec3(0.88), randomCenter) - local;
        float nearest = dot(centerOffset, centerOffset);
        float second = 4.0;
        float cellTone = randomCenter.z;
        for (int z = -1; z <= 1; z++) {
          for (int y = -1; y <= 1; y++) {
            for (int x = -1; x <= 1; x++) {
              vec3 neighbor = vec3(float(x), float(y), float(z));
              if (x == 0 && y == 0 && z == 0) continue;
              vec3 boxDistance = max(abs(neighbor + 0.5 - local) - 0.38, vec3(0.0));
              if (dot(boxDistance, boxDistance) > second) continue;
              vec3 random = cellHash(cell + neighbor);
              vec3 offset = neighbor + mix(vec3(0.12), vec3(0.88), random) - local;
              float distanceSquared = dot(offset, offset);
              if (distanceSquared < nearest) cellTone = random.z;
              second = min(second, max(nearest, distanceSquared));
              nearest = min(nearest, distanceSquared);
            }
          }
        }
        // Dark lanes form where two randomly placed granules are equally close.
        float interior = smoothstep(0.015, 0.28, second - nearest);
        return mix(-0.85, mix(0.16, 0.65, cellTone), interior);
      }

      void main() {
        vec2 point = diskPoint * ${diskOverscan.toFixed(1)};
        float radius = length(point);
        float edge = max(fwidth(radius) * 0.72, 0.0001);
        float disk = 1.0 - smoothstep(1.0 - edge, 1.0 + edge, radius);
        float cosine = sqrt(max(0.0, 1.0 - radius * radius));
        vec3 body = diskToStar * vec3(point, cosine);
        vec3 granulePoint = body * 32.0 + vec3(11.4, 23.1, 7.6);
        float footprint = max(length(dFdx(granulePoint)), length(dFdy(granulePoint)));
        float detail = 1.0 - smoothstep(0.36, 0.9, footprint);
        float textureContrast = 0.0;
        if (radius < 1.0 && detail > 0.0 && surfaceContrast > 0.0) {
          float broadVariation = surfaceVariation(body * 9.0 + vec3(7.6, 3.0, 16.1));
          textureContrast = (granulation(granulePoint) + 0.72 * broadVariation) * surfaceContrast * detail;
        }
        float brightness = (1.0 - limbDarkening * (1.0 - cosine)) * (1.0 + textureContrast);
        gl_FragColor = vec4(emission * brightness * radianceScale, disk);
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

  function releaseGraphics() {
    geometry.dispose();
    material.dispose();
  }

  return {
    emission,
    releaseGraphics,
    mesh: disk,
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
      // Sky disks share the same sphere, so draw nearer stars after farther ones.
      disk.renderOrder = inWorld ? 0 : 1 + 1 / (1 + distance);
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
      const radiance = 0.24 * exposure * light.irradiance / (light.radius * light.radius);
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
      releaseGraphics();
    },
  };
}
