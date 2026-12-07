import { Mesh, OrthographicCamera, PerspectiveCamera, PlaneGeometry, Scene, ShaderMaterial, Vector3, type Texture, type WebGLRenderer } from 'three';
import { sampleBlackHoleSky, type createBlackHoleSky } from './black-hole-sky';
import { criticalImpact, diskInnerRadius } from './black-hole';
import { createBlackHoleTraces, traceWidth } from './black-hole-traces';
import { blackHoleOrbitLookup, createBlackHoleOrbitTable } from './black-hole-orbits';
import type { SceneBlackHole } from './space-scene';

export function createBlackHoleRenderer(
  renderer: WebGLRenderer, scene: Scene, sky: ReturnType<typeof createBlackHoleSky>, radianceScale: { value: number }, diskGain: { value: number },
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
    skyTraces: { value: null as Texture | null },
    useSkyTraces: { value: false },
    orbitTable: { value: null as Texture | null },
    orbitExitTable: { value: null as Texture | null },
    orbitInverseTable: { value: null as Texture | null },
    orbitTableReady: { value: false },
    orbitTableLinear: { value: false },
    ...sky.starUniforms,
    skyMap: { value: sky.texture },
    viewToSky: { value: sky.viewToSky },
    radianceScale, diskGain,
  };
  let traces: ReturnType<typeof createBlackHoleTraces>;
  let orbits: ReturnType<typeof createBlackHoleOrbitTable>;
  let triedOrbits = false;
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
      ${blackHoleOrbitLookup}
      uniform vec3 centerInView;
      uniform vec3 diskNormal;
      uniform vec3 diskAxis;
      uniform float diskOuterRadius;
      uniform bool perspective;
      uniform float diskPhase;
      uniform sampler2D skyTraces;
      uniform bool useSkyTraces;
      uniform mat3 viewToSky;
      uniform float radianceScale;
      uniform float diskGain;
      varying vec3 pixelInView;
      const vec3 shadow = vec3(0.0);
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
        float orbitalRate = 4.0 / radius;
        float swirl = azimuth - diskPhase * orbitalRate * sqrt(orbitalRate) + 2.7 * logR;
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
        float glow = shift * shift * shift * turbulence * (0.15 + 3.7 * heat);
        vec3 tint = mix(vec3(1.0, 0.15, 0.025), vec3(1.0, 0.86, 0.64), clamp(heat * shift, 0.0, 1.0));
        return vec4(glow * tint * diskGain, (1.0 - smoothstep(diskOuterRadius - 2.3, diskOuterRadius, radius))
          * smoothstep(innerRadius, innerRadius + 0.24, radius));
      }

      vec3 escapedLight(vec3 radial, vec3 tangent, float exitAngle, vec3 weakExit, float weakWeight) {
        vec3 escaped = radial * cos(exitAngle) + tangent * sin(exitAngle);
        return skyLight(viewToSky * normalize(mix(escaped, weakExit, weakWeight)));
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
          vec3 light = radialSpeed > 0.0 ? skyLight(viewToSky * ray) : shadow;
          gl_FragColor = vec4(light * radianceScale, 0.0);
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
          // sin/cos(atan(angularSpeed, radialSpeed)) are already the
          // components of the normalized incoming ray. Rotate it directly.
          float c = cos(deflection), s = sin(deflection);
          weakExit = radial * (radialSpeed * c - angularSpeed * s)
            + tangent * (angularSpeed * c + radialSpeed * s);
          if (weakFieldWeight >= 1.0) {
            gl_FragColor = vec4(skyLight(viewToSky * weakExit) * radianceScale, 0.0);
            return;
          }
        }
        // The conserved impact parameter puts a lower bound on the closest approach.
        // Cache only rays that cannot reach the disk, keeping its images independent of quality.
        float diskImpact = diskOuterRadius * inversesqrt(1.0 - 1.0 / diskOuterRadius);
        if (useSkyTraces && radialSpeed < 0.0 && impact >= diskImpact) {
          const float columns = ${traceWidth}.0;
          float fraction = (impact - diskImpact) / (diskOuterRadius + 8.0 - diskImpact);
          float column = (0.5 + (columns - 1.0) * fraction) / columns;
          float exitAngle = texture2D(skyTraces, vec2(column, 0.5)).r;
          if (exitAngle >= 0.0) {
            gl_FragColor = vec4(escapedLight(radial, tangent, exitAngle, weakExit, weakFieldWeight) * radianceScale, 0.0);
            return;
          }
        }
        float velocity = -radialSpeed / impact;

        // The ray crosses the disk plane at intervals of pi in its orbital plane.
        vec2 plane = vec2(dot(tangent, diskNormal), -dot(radial, diskNormal));
        float crossing = dot(plane, plane) < 1.0e-10 ? 20.0 : mod(atan(plane.y, plane.x), pi);
        vec4 emission = vec4(0.0);
        vec3 background = shadow;
        float angle = 0.0;
        // Use smaller steps around the unstable photon orbit to resolve the far side of the disk.
        float ringDistance = smoothstep(0.15, 2.1, abs(impact - criticalImpact));
        float stepSize = mix(0.024, 0.071, ringDistance);
        float outerU = 1.0 / diskOuterRadius;
        const float innerU = 1.0 / innerRadius;
        bool useOrbit = false;
        float column = 0.0, observerAngle = 0.0, tableExit = -1.0;
        float orbitDirection = radialSpeed > 0.0 ? -1.0 : 1.0;
        if (hasOrbitColumn(impact, criticalImpact)) {
          column = orbitColumn(impact, criticalImpact);
          tableExit = orbitExit(column);
          if (radialSpeed < 0.0 && u <= outerU && impact * u <= 0.88) {
            // Retain the cheap quadrature for distant incoming observers.
            observerAngle = orbitObserverAngle(impact, u);
            useOrbit = true;
          } else if (abs(velocity) >= 0.005 && u < 0.85
            && abs(impact - criticalImpact) >= 2.0 * orbitCriticalGap
            && (impact < criticalImpact || u < 2.0 / 3.0)) {
            // Supercritical inner trajectories are disconnected from infinity;
            // keep them, the near-horizon and near-critical rays on direct RKN.
            useOrbit = locateOrbitObserver(column, u, velocity, tableExit, observerAngle);
          }
        }
        if (useOrbit) {
          float exitAngle = orbitDirection < 0.0 ? observerAngle : (tableExit < 0.0 ? -1.0 : tableExit - observerAngle);
          float tableSpan = orbitDirection < 0.0 ? observerAngle : (orbitTableSize.y - 1.0) * orbitAngleStep - observerAngle;
          float maxAngle = min(328.0 * stepSize, tableSpan);
          bool escapes = exitAngle >= 0.0 && exitAngle <= maxAngle;
          if (escapes) maxAngle = exitAngle;
          // Disk crossings are pi apart in the ray plane. Sample only these
          // locations instead of marching every intermediate angular step.
          for (int hitIndex = 0; hitIndex < 5; hitIndex++) {
            if (crossing >= maxAngle) break;
            vec2 state = orbitSample(column, observerAngle + orbitDirection * crossing);
            float diskU = state.x;
            if (diskU > outerU && diskU < innerU) {
              float c = cos(crossing), s = sin(crossing);
              vec3 hit = radial * c + tangent * s;
              vec3 along = -radial * s + tangent * c;
              vec3 direction = normalize(along * diskU * sqrt(1.0 - diskU) - hit * (state.y * orbitDirection));
              vec4 disk = diskColor(hit, 1.0 / diskU, direction);
              emission += (1.0 - emission.a) * vec4(disk.rgb * disk.a, disk.a);
              if (emission.a >= 0.999) break;
            }
            crossing += pi;
          }
          // At exactly opaque coverage the background term is zero. Defer
          // the sky texture and star-cell queries until visibility is known.
          if (escapes && emission.a < 1.0) {
            background = escapedLight(radial, tangent, exitAngle, weakExit, weakFieldWeight);
          }
          gl_FragColor = vec4((emission.rgb + (1.0 - emission.a) * background) * radianceScale, 0.0);
          return;
        }
        // Preserve the original integrator for critical, disconnected,
        // near-horizon and poorly resolved tangential trajectories.
        float stepSquared = stepSize * stepSize;
        for (int step = 0; step < 328; step++) {
          // Fourth-order Runge–Kutta–Nyström keeps the turning point continuous.
          float startForce = radialAcceleration(u);
          float middleForce = radialAcceleration(u + 0.5 * stepSize * velocity + 0.125 * stepSquared * startForce);
          float endForce = radialAcceleration(u + stepSize * velocity + 0.5 * stepSquared * middleForce);
          float nextU = u + stepSize * velocity + stepSquared * (startForce + 2.0 * middleForce) / 6.0;
          float nextVelocity = velocity + stepSize * (startForce + 4.0 * middleForce + endForce) / 6.0;
          if (angle <= crossing && crossing < angle + stepSize) {
            float fraction = (crossing - angle) / stepSize;
            float diskU = mix(u, nextU, fraction)
              - fraction * (1.0 - fraction) * 0.5 * stepSquared * middleForce;
            if (diskU > outerU && diskU < innerU) {
              float cosCrossing = cos(crossing), sinCrossing = sin(crossing);
              vec3 hit = radial * cosCrossing + tangent * sinCrossing;
              vec3 along = -radial * sinCrossing + tangent * cosCrossing;
              vec3 direction = normalize(along * diskU * sqrt(1.0 - diskU) - hit * mix(velocity, nextVelocity, fraction));
              vec4 disk = diskColor(hit, 1.0 / diskU, direction);
              emission += (1.0 - emission.a) * vec4(disk.rgb * disk.a, disk.a);
              if (emission.a >= 0.999) break;
            }
            crossing += pi;
          }
          if (nextU >= 1.0) break;
          // A subcritical ray moving inward past the last emitting radius can only hit the horizon.
          if (impact < criticalImpact && nextU >= innerU && nextVelocity > 0.0) break;
          if (nextU <= 0.0) {
            float exitAngle = angle + stepSize * u / (u - nextU);
            background = escapedLight(radial, tangent, exitAngle, weakExit, weakFieldWeight);
            break;
          }
          angle += stepSize;
          velocity = nextVelocity;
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

  function prepare() {
    if (!triedOrbits) {
      triedOrbits = true;
      orbits = createBlackHoleOrbitTable(renderer);
      if (orbits) {
        uniforms.orbitTable.value = orbits.texture;
        uniforms.orbitExitTable.value = orbits.exitTexture;
        uniforms.orbitInverseTable.value = orbits.inverseTexture;
        uniforms.orbitTableLinear.value = orbits.linear;
        uniforms.orbitTableReady.value = true;
        renderer.initTexture(orbits.texture);
        renderer.initTexture(orbits.exitTexture);
        renderer.initTexture(orbits.inverseTexture);
      }
    }
  }

  return {
    prepare,
    prepareShaders(camera: PerspectiveCamera) {
      const visible = disk.visible;
      disk.visible = true;
      try { return renderer.compileAsync(disk, camera, scene); }
      finally { disk.visible = visible; }
    },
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
      uniforms.useSkyTraces.value = false;
      prepare();
      const observerRadius = distance / horizonRadius;
      const outerImpact = diskOuterRadius + 8;
      if (!orbits && quality < 1 && camera instanceof PerspectiveCamera && observerRadius > outerImpact) {
        traces ??= createBlackHoleTraces(renderer);
        if (traces) {
          const firstImpact = diskOuterRadius / Math.sqrt(1 - 1 / diskOuterRadius);
          traces.update(observerRadius, firstImpact, outerImpact);
          uniforms.skyTraces.value = traces.texture;
          uniforms.useSkyTraces.value = true;
        }
      }
      return coversBackground;
    },
    dispose() {
      disk.removeFromParent();
      geometry.dispose();
      material.dispose();
      traces?.dispose();
      orbits?.dispose();
    },
  };
}
