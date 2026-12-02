import { Mesh, OrthographicCamera, PerspectiveCamera, PlaneGeometry, Scene, ShaderMaterial, Vector3, type Texture, type WebGLRenderer } from 'three';
import { sampleBlackHoleSky, type createBlackHoleSky } from './black-hole-sky';
import { criticalImpact, diskInnerRadius } from './black-hole';
import { createBlackHoleTraces, traceAngleLimit, traceSamples, traceWidth } from './black-hole-traces';
import type { SceneBlackHole } from './space-scene';

export function createBlackHoleRenderer(
  renderer: WebGLRenderer, scene: Scene, sky: ReturnType<typeof createBlackHoleSky>, radianceScale: { value: number },
) {
  const geometry = new PlaneGeometry(2, 2);
  const uniforms = {
    centerInView: { value: new Vector3() },
    diskNormal: { value: new Vector3() },
    diskAxis: { value: new Vector3() },
    horizonRadius: { value: 1 },
    diskOuterRadius: { value: 11 },
    perspective: { value: true },
    diskPhase: { value: 0 },
    stepScale: { value: 1 },
    rayTraces: { value: null as Texture | null },
    useRayTraces: { value: false },
    skyMap: { value: sky.texture },
    viewToSky: { value: sky.viewToSky },
    radianceScale,
  };
  let traces: ReturnType<typeof createBlackHoleTraces>;
  const material = new ShaderMaterial({
    uniforms,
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
      ${sampleBlackHoleSky}
      uniform vec3 centerInView;
      uniform vec3 diskNormal;
      uniform vec3 diskAxis;
      uniform float diskOuterRadius;
      uniform bool perspective;
      uniform float diskPhase;
      uniform float stepScale;
      uniform sampler2D rayTraces;
      uniform bool useRayTraces;
      uniform mat3 viewToSky;
      uniform float radianceScale;
      varying vec3 pixelInView;
      const vec3 shadow = vec3(0.00004, 0.00006, 0.00012);
      const float criticalImpact = ${criticalImpact};
      const float innerRadius = ${diskInnerRadius.toFixed(1)};

      float radialAcceleration(float u) {
        // Schwarzschild null geodesic in the ray's orbital plane, with u = R_s / r.
        return 1.5 * u * u - u;
      }

      float diskNoise(vec2 p) {
        vec2 cell = floor(p);
        vec2 f = smoothstep(vec2(0.0), vec2(1.0), fract(p));
        vec4 hash = fract(sin(vec4(dot(cell, vec2(27.1, 53.7))) + vec4(0.0, 27.1, 53.7, 80.8)) * 43758.55);
        return mix(mix(hash.x, hash.y, f.x), mix(hash.z, hash.w, f.x), f.y);
      }

      vec4 diskColor(vec3 radial, float radius, vec3 ray) {
        float azimuth = atan(dot(radial, cross(diskNormal, diskAxis)), dot(radial, diskAxis));
        float logR = log(radius);
        float swirl = azimuth - diskPhase * pow(4.0 / radius, 1.5) + 2.7 * logR;
        // Periodic azimuthal coordinates avoid a seam and stretch turbulence along the flow.
        vec2 circle = vec2(cos(swirl), sin(swirl));
        float flow = diskNoise(vec2(18.0 * logR, 0.0) + circle * 2.2);
        float filaments = diskNoise(vec2(82.0 * logR + 2.1 * flow, 0.0) + circle * 7.0);
        float turbulence = 0.32 + 0.55 * flow + 0.27 * filaments;
        vec3 orbitDirection = normalize(cross(diskNormal, radial));
        float speed = inversesqrt(2.0 * (radius - 1.0));
        float shift = sqrt((1.0 - 1.0 / radius) * (1.0 - speed * speed))
          / (1.0 + speed * dot(orbitDirection, ray));
        float heat = pow(innerRadius / radius, 1.35);
        float glow = pow(shift, 3.0) * turbulence * (0.15 + 3.7 * heat);
        vec3 tint = mix(vec3(1.0, 0.15, 0.025), vec3(1.0, 0.86, 0.64), clamp(heat * shift, 0.0, 1.0));
        return vec4(glow * tint, (1.0 - smoothstep(diskOuterRadius - 2.3, diskOuterRadius, radius))
          * smoothstep(innerRadius, innerRadius + 0.24, radius));
      }

      vec3 cachedLight(vec3 radial, vec3 tangent, float impact, float crossing, vec3 weakExit, float weakWeight) {
        const float rows = ${traceSamples + 1}.0;
        const float columns = ${traceWidth}.0;
        const float angleLimit = ${traceAngleLimit}.0;
        float column = (0.5 + (columns - 1.0) * impact / (diskOuterRadius + 8.0)) / columns;
        float outerU = 1.0 / diskOuterRadius;
        const float innerU = 1.0 / innerRadius;
        vec4 emission = vec4(0.0);
        for (int layer = 0; layer < 3; layer++) {
          if (crossing > angleLimit || emission.a >= 0.999) break;
          float row = (0.5 + (rows - 2.0) * crossing / angleLimit) / rows;
          vec2 trace = texture2D(rayTraces, vec2(column, row)).rg;
          if (trace.x > outerU && trace.x < innerU) {
            float cosine = cos(crossing), sine = sin(crossing);
            vec3 hit = radial * cosine + tangent * sine;
            vec3 along = -radial * sine + tangent * cosine;
            vec3 direction = normalize(along * trace.x * sqrt(1.0 - trace.x) - hit * trace.y);
            vec4 disk = diskColor(hit, 1.0 / trace.x, direction);
            emission += (1.0 - emission.a) * vec4(disk.rgb * disk.a, disk.a);
          }
          crossing += pi;
        }
        vec3 background = shadow;
        float exitAngle = texture2D(rayTraces, vec2(column, (rows - 0.5) / rows)).r;
        if (exitAngle >= 0.0 && emission.a < 0.999) {
          vec3 escaped = radial * cos(exitAngle) + tangent * sin(exitAngle);
          background = skyLight(viewToSky * normalize(mix(escaped, weakExit, weakWeight)));
        }
        return emission.rgb + (1.0 - emission.a) * background;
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
          gl_FragColor = vec4(shadow * radianceScale, 0.0);
          return;
        }
        tangent /= angularSpeed;
        float u = 1.0 / distance;
        float redshift = sqrt(max(0.01, 1.0 - u));
        float impact = distance * angularSpeed / redshift;
        // Away from the disk the weak-field expansion avoids tracing unobstructed rays.
        float weakFieldWeight = smoothstep(diskOuterRadius + 2.0, diskOuterRadius + 8.0, impact);
        vec3 weakExit = vec3(0.0);
        if (weakFieldWeight > 0.0) {
          float inverseImpact = 1.0 / impact;
          float deflection = (1.0 - radialSpeed) * inverseImpact * (1.0 + 1.47262 * inverseImpact);
          float weakExitAngle = atan(angularSpeed, radialSpeed) + deflection;
          weakExit = radial * cos(weakExitAngle) + tangent * sin(weakExitAngle);
          if (weakFieldWeight >= 1.0) {
            gl_FragColor = vec4(skyLight(viewToSky * weakExit) * radianceScale, 0.0);
            return;
          }
        }
        float velocity = -radialSpeed * u * sqrt(max(0.0, 1.0 - u)) / angularSpeed;

        // The ray crosses the disk plane at intervals of pi in its orbital plane.
        vec2 plane = vec2(dot(tangent, diskNormal), -dot(radial, diskNormal));
        float crossing = dot(plane, plane) < 1.0e-10 ? 20.0 : mod(atan(plane.y, plane.x), pi);
        // Interpolation is poorly conditioned on the photon ring, so those rays are still traced directly.
        if (useRayTraces && radialSpeed < 0.0 && impact > 0.1 && abs(impact - criticalImpact) > 0.32) {
          gl_FragColor = vec4(cachedLight(radial, tangent, impact, crossing, weakExit, weakFieldWeight) * radianceScale, 0.0);
          return;
        }
        vec4 emission = vec4(0.0);
        vec3 background = shadow;
        float angle = 0.0;
        // Use smaller steps around the unstable photon orbit to resolve the far side of the disk.
        float ringDistance = smoothstep(0.15, 2.1, abs(impact - criticalImpact));
        float stepSize = mix(0.024, 0.071 * stepScale, ringDistance);
        float outerU = 1.0 / diskOuterRadius;
        const float innerU = 1.0 / innerRadius;
        for (int step = 0; step < 328; step++) {
          // Velocity Verlet integration keeps the turning point continuous.
          float halfVelocity = velocity + 0.5 * stepSize * radialAcceleration(u);
          float nextU = u + stepSize * halfVelocity;
          if (angle <= crossing && crossing < angle + stepSize) {
            float diskU = mix(u, nextU, (crossing - angle) / stepSize);
            if (diskU > outerU && diskU < innerU) {
              float cosCrossing = cos(crossing), sinCrossing = sin(crossing);
              vec3 hit = radial * cosCrossing + tangent * sinCrossing;
              vec3 along = -radial * sinCrossing + tangent * cosCrossing;
              vec3 direction = normalize(along * diskU * sqrt(1.0 - diskU) - hit * halfVelocity);
              vec4 disk = diskColor(hit, 1.0 / diskU, direction);
              emission += (1.0 - emission.a) * vec4(disk.rgb * disk.a, disk.a);
              if (emission.a >= 0.999) break;
            }
            crossing += pi;
          }
          if (nextU >= 1.0) break;
          // A subcritical ray moving inward past the last emitting radius can only hit the horizon.
          if (impact < criticalImpact && nextU >= innerU && halfVelocity > 0.0) break;
          if (nextU <= 0.0) {
            float exitAngle = angle + stepSize * u / (u - nextU);
            vec3 escaped = radial * cos(exitAngle) + tangent * sin(exitAngle);
            background = skyLight(viewToSky * normalize(mix(escaped, weakExit, weakFieldWeight)));
            break;
          }
          angle += stepSize;
          velocity = halfVelocity + 0.5 * stepSize * radialAcceleration(nextU);
          u = nextU;
        }
        gl_FragColor = vec4((emission.rgb + (1.0 - emission.a) * background) * radianceScale, 0.0);
      }
    `,
  });
  const disk = new Mesh(geometry, material);
  disk.visible = false;
  scene.add(disk);
  const offset = new Vector3();
  const corner = new Vector3();

  return {
    update(blackHole: SceneBlackHole | undefined, camera: OrthographicCamera | PerspectiveCamera, elapsedHours: number, quality = 1) {
      disk.visible = false;
      if (!blackHole) return false;
      const { position, horizonRadius, diskOuterRadius } = blackHole;
      disk.position.set(...position);
      const distance = offset.subVectors(disk.position, camera.position).length();
      const center = uniforms.centerInView.value.copy(disk.position).applyMatrix4(camera.matrixWorldInverse);
      if (distance <= horizonRadius || center.z >= 0) return false;
      const coversBackground = -center.z >= camera.near && -center.z <= camera.far;
      disk.visible = true;
      // Cover the whole projected background, including off-axis projection offsets.
      let width = 0, height = 0;
      for (const edge of [-1, 1]) {
        corner.set(edge, edge, 0).applyMatrix4(camera.projectionMatrixInverse);
        if (camera instanceof PerspectiveCamera) corner.multiplyScalar(center.z / corner.z);
        width = Math.max(width, Math.abs(center.x - corner.x));
        height = Math.max(height, Math.abs(center.y - corner.y));
      }
      disk.scale.set(width * 1.001, height * 1.001, 1);
      disk.quaternion.copy(camera.quaternion);
      uniforms.horizonRadius.value = horizonRadius;
      center.divideScalar(horizonRadius);
      uniforms.diskNormal.value.set(0, 1, 0).transformDirection(camera.matrixWorldInverse);
      uniforms.diskAxis.value.set(1, 0, 0).transformDirection(camera.matrixWorldInverse);
      uniforms.diskOuterRadius.value = diskOuterRadius;
      uniforms.perspective.value = camera instanceof PerspectiveCamera;
      uniforms.diskPhase.value = elapsedHours * 0.85;
      uniforms.stepScale.value = 1.0 + 1.2 * (1.0 - quality);
      uniforms.useRayTraces.value = false;
      if (quality < 1 && camera instanceof PerspectiveCamera && distance > 8 * horizonRadius) {
        traces ??= createBlackHoleTraces(renderer);
        if (traces) {
          traces.update(distance / horizonRadius, diskOuterRadius + 8);
          uniforms.rayTraces.value = traces.texture;
          uniforms.useRayTraces.value = true;
        }
      }
      return coversBackground;
    },
    dispose() {
      disk.removeFromParent();
      geometry.dispose();
      material.dispose();
      traces?.dispose();
    },
  };
}
