import { Camera, Mesh, PerspectiveCamera, PlaneGeometry, Scene, ShaderMaterial, Vector3 } from 'three';
import type { SceneBlackHole } from './space-scene';

export function createBlackHoleRenderer(scene: Scene) {
  const geometry = new PlaneGeometry(2, 2);
  const uniforms = {
    centerInView: { value: new Vector3() },
    diskNormal: { value: new Vector3() },
    diskAxis: { value: new Vector3() },
    horizonRadius: { value: 1 },
    diskOuterRadius: { value: 11 },
    perspective: { value: true },
    diskPhase: { value: 0 },
  };
  const material = new ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    vertexShader: /* glsl */ `
      uniform float horizonRadius;
      varying vec3 pixelInView;

      void main() {
        vec4 point = modelViewMatrix * vec4(position, 1.0);
        pixelInView = point.xyz / horizonRadius;
        gl_Position = projectionMatrix * point;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 centerInView;
      uniform vec3 diskNormal;
      uniform vec3 diskAxis;
      uniform float diskOuterRadius;
      uniform bool perspective;
      uniform float diskPhase;
      varying vec3 pixelInView;

      float radialAcceleration(float u) {
        // Schwarzschild null geodesic in the ray's orbital plane, with u = R_s / r.
        return 1.5 * u * u - u;
      }

      vec4 diskColor(vec3 radial, float radius, vec3 ray) {
        float azimuth = atan(dot(radial, cross(diskNormal, diskAxis)), dot(radial, diskAxis));
        float swirl = azimuth - diskPhase + 1.9 * log(radius);
        float bands = 0.63 + 0.16 * sin(19.0 * log(radius) + 4.0 * sin(swirl * 3.0))
          + 0.10 * sin(61.0 * log(radius) - 5.0 * swirl)
          + 0.08 * sin(16.0 * swirl + radius * 3.1);
        vec3 orbitDirection = normalize(cross(diskNormal, radial));
        float speed = inversesqrt(2.0 * (radius - 1.0));
        float shift = sqrt((1.0 - 1.0 / radius) * (1.0 - speed * speed))
          / (1.0 + speed * dot(orbitDirection, ray));
        float heat = pow(3.0 / radius, 1.3);
        float glow = pow(shift, 3.0) * bands * (0.5 + 3.4 * heat);
        vec3 tint = mix(vec3(1.0, 0.20, 0.035), vec3(1.0, 0.80, 0.46), heat);
        vec3 color = pow(1.0 - exp(-glow * tint), vec3(1.0 / 2.2));
        return vec4(color, (1.0 - smoothstep(diskOuterRadius - 2.0, diskOuterRadius, radius))
          * smoothstep(3.0, 3.16, radius));
      }

      void main() {
        vec3 origin = (perspective ? vec3(0.0) : vec3(pixelInView.xy, 0.0)) - centerInView;
        vec3 ray = perspective ? normalize(pixelInView) : vec3(0.0, 0.0, -1.0);
        float distance = length(origin);
        vec3 radial = origin / distance;
        float radialSpeed = dot(radial, ray);
        vec3 tangent = ray - radial * radialSpeed;
        float angularSpeed = length(tangent);
        if (angularSpeed < 0.00001) {
          gl_FragColor = vec4(0.001, 0.001, 0.003, 1.0);
          return;
        }
        tangent /= angularSpeed;
        float u = 1.0 / distance;
        float velocity = -radialSpeed * u * sqrt(max(0.0, 1.0 - u)) / angularSpeed;
        float impact = distance * angularSpeed / sqrt(max(0.01, 1.0 - u));
        if (impact > diskOuterRadius + 2.0) discard;

        // The ray crosses the disk plane at intervals of pi in its orbital plane.
        float crossing = mod(atan(-dot(radial, diskNormal), dot(tangent, diskNormal)), 3.14159265);
        vec4 emission = vec4(0.0);
        const float stepSize = 0.036;
        for (int step = 0; step < 190; step++) {
          float angle = float(step) * stepSize;
          if (u >= 1.0) {
            emission.rgb += (1.0 - emission.a) * vec3(0.001, 0.001, 0.003);
            emission.a = 1.0;
            break;
          }
          if (u <= 0.0) break;
          // Velocity Verlet integration keeps the turning point continuous.
          float halfVelocity = velocity + 0.5 * stepSize * radialAcceleration(u);
          float nextU = u + stepSize * halfVelocity;
          if (angle <= crossing && crossing < angle + stepSize) {
            float diskU = mix(u, nextU, (crossing - angle) / stepSize);
            if (diskU > 1.0 / diskOuterRadius && diskU < 1.0 / 3.0) {
              vec3 hit = radial * cos(crossing) + tangent * sin(crossing);
              vec3 along = -radial * sin(crossing) + tangent * cos(crossing);
              vec3 direction = normalize(along * diskU * sqrt(1.0 - diskU) - hit * halfVelocity);
              vec4 disk = diskColor(hit, 1.0 / diskU, direction);
              emission += (1.0 - emission.a) * vec4(disk.rgb * disk.a, disk.a);
              if (emission.a >= 0.999) break;
            }
            crossing += 3.14159265;
          }
          velocity = halfVelocity + 0.5 * stepSize * radialAcceleration(nextU);
          u = nextU;
        }
        if (emission.a <= 0.0) discard;
        gl_FragColor = vec4(emission.rgb / emission.a, emission.a);
      }
    `,
  });
  const disk = new Mesh(geometry, material);
  disk.visible = false;
  scene.add(disk);
  const offset = new Vector3();

  return {
    update(blackHole: SceneBlackHole | undefined, camera: Camera, elapsedHours: number) {
      disk.visible = false;
      if (!blackHole) return;
      const { position, horizonRadius, diskOuterRadius } = blackHole;
      disk.position.set(...position);
      const distance = offset.subVectors(disk.position, camera.position).length();
      const extent = (diskOuterRadius + 2) * horizonRadius;
      const center = uniforms.centerInView.value.copy(disk.position).applyMatrix4(camera.matrixWorldInverse);
      if (distance <= extent || center.z >= 0) return;
      disk.visible = true;
      disk.scale.setScalar(extent * distance / Math.sqrt(distance * distance - extent * extent));
      disk.quaternion.copy(camera.quaternion);
      uniforms.horizonRadius.value = horizonRadius;
      center.divideScalar(horizonRadius);
      uniforms.diskNormal.value.set(0, 1, 0).transformDirection(camera.matrixWorldInverse);
      uniforms.diskAxis.value.set(1, 0, 0).transformDirection(camera.matrixWorldInverse);
      uniforms.diskOuterRadius.value = diskOuterRadius;
      uniforms.perspective.value = camera instanceof PerspectiveCamera;
      uniforms.diskPhase.value = elapsedHours * 0.65 % (2 * Math.PI);
    },
    dispose() {
      disk.removeFromParent();
      geometry.dispose();
      material.dispose();
    },
  };
}
