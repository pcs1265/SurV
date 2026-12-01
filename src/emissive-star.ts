import { Camera, Mesh, PerspectiveCamera, PlaneGeometry, Scene, ShaderMaterial, Vector3 } from 'three';
import type { SceneLight } from './space-scene';

const skyDistance = 40;
const haloRadius = 4;

export function createEmissiveStar(world: Scene, sky: Scene) {
  const geometry = new PlaneGeometry(2, 2);
  const color = new Vector3();
  const material = new ShaderMaterial({
    uniforms: {
      emission: { value: color }, haloRadius: { value: haloRadius },
      radiance: { value: 1 }, hdr: { value: false },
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
      uniform float haloRadius;
      uniform float radiance;
      uniform bool hdr;
      varying vec2 diskPoint;
      void main() {
        float radius = length(diskPoint) * haloRadius;
        float edge = max(fwidth(radius) * 0.72, 0.0001);
        float disk = 1.0 - smoothstep(1.0 - edge, 1.0 + edge, radius);
        float cosine = sqrt(max(0.0, 1.0 - radius * radius));
        vec3 surfaceRadiance = emission * radiance * (0.55 + 0.45 * cosine);
        if (hdr) {
          // Keep the saturated core from clipping partially covered edge pixels to white.
          vec3 edgeColor = min(surfaceRadiance, vec3(1.0));
          gl_FragColor = vec4(mix(edgeColor, surfaceRadiance, smoothstep(0.72, 0.98, disk)), disk);
          return;
        }

        vec3 surface = pow(min(surfaceRadiance, vec3(1.0)), vec3(1.0 / 2.2));
        float bloom = 0.43 * exp(-1.25 * max(0.0, radius - 1.0))
          * (1.0 - smoothstep(3.1, haloRadius, radius));
        vec3 glow = pow(min(emission * radiance, vec3(1.0)), vec3(1.0 / 2.2));
        float alpha = disk + bloom * (1.0 - disk);
        gl_FragColor = vec4((surface * disk + glow * bloom * (1.0 - disk)) / max(alpha, 0.0001), alpha);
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

  return {
    update(light: SceneLight | undefined, camera: Camera, skyCamera: PerspectiveCamera) {
      disk.visible = Boolean(light && light.radius > 0 && light.irradiance > 0);
      if (!light || !disk.visible) return false;
      position.set(...light.position);
      offset.subVectors(position, camera.position);
      const distance = offset.length();
      if (distance <= light.radius) {
        disk.visible = false;
        return false;
      }

      // The same sphere's angular radius sets the disk size in either pass.
      const angularScale = light.radius / Math.sqrt(distance * distance - light.radius * light.radius);
      const depth = -viewPosition.copy(position).applyMatrix4(camera.matrixWorldInverse).z;
      const inWorld = camera instanceof PerspectiveCamera && depth >= camera.near && depth <= camera.far;
      const scene = inWorld ? world : sky;
      if (disk.parent !== scene) scene.add(disk);
      disk.renderOrder = inWorld ? 0 : 1;
      disk.position.copy(inWorld ? position : offset.setLength(skyDistance));
      disk.scale.setScalar(angularScale * (inWorld ? distance : skyDistance) * haloRadius);
      disk.lookAt(inWorld ? camera.position : skyOrigin);

      // Surface radiance stays constant with distance. Angular size controls total image energy.
      material.uniforms.radiance.value = 1.9 * Math.log1p(light.irradiance / (light.radius * light.radius));
      color.set(...light.color).clampScalar(0, 1);

      const displayCamera = inWorld ? camera : skyCamera;
      viewPosition.copy(disk.position).applyMatrix4(displayCamera.matrixWorldInverse);
      if (viewPosition.z >= 0) return false;
      const projection = displayCamera.projectionMatrix;
      const margin = disk.scale.x * Math.max(projection.elements[0], projection.elements[5]) / -viewPosition.z;
      viewPosition.applyMatrix4(projection);
      return Math.abs(viewPosition.x) < 1 + margin && Math.abs(viewPosition.y) < 1 + margin;
    },
    setHdr(enabled: boolean) {
      material.uniforms.hdr.value = enabled;
    },
    dispose() {
      disk.removeFromParent();
      geometry.dispose();
      material.dispose();
    },
  };
}
