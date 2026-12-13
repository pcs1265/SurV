import { Quaternion, Vector2, Vector3, type Group } from 'three';
import type { SceneLight } from './space-scene';

// Up to six planets with three moons each in the generated systems.
const capacity = 24;

export function createEclipseFrame() {
  const counts = new Vector2();
  const stars = [new Vector2(), new Vector2()];
  const disks = new Float32Array(2 * capacity * 4);
  const inverse = new Quaternion();
  const axis = new Vector3(), offset = new Vector3();
  let revision = -1;

  return {
    uniforms: {
      eclipseCount: { value: counts },
      eclipseStar: { value: stars },
      eclipseDisk: { value: disks },
    },
    update(version: number, receiver: Group, extent: number, lights: readonly SceneLight[],
      bodies: Iterable<{ group: Group }>) {
      // Camera motion alone cannot change body-local shadows.
      if (revision === version) return;
      revision = version;
      counts.set(0, 0);
      const radius = receiver.scale.x;
      inverse.copy(receiver.quaternion).invert();
      for (let i = 0; i < lights.length; i++) {
        const light = lights[i];
        axis.set(...light.position).sub(receiver.position);
        const distance = axis.length();
        if (!(distance > light.radius && light.radius > 0)) continue;
        axis.divideScalar(distance);
        stars[i].set(radius / distance, light.radius / distance);
        const slope = light.radius / Math.sqrt(distance * distance - light.radius * light.radius);
        let count = 0;
        for (const { group } of bodies) {
          if (group === receiver) continue;
          offset.subVectors(group.position, receiver.position);
          const depth = offset.dot(axis);
          if (depth <= 0 || depth >= distance) continue;
          // Bound every ray from the receiving sphere to the stellar limb.
          // Include off-camera casters, and reject misses before any GPU work.
          const reach = extent * radius + group.scale.x + (depth + extent * radius) * slope;
          if (offset.lengthSq() - depth * depth > reach * reach) continue;
          const base = 4 * (i * capacity + count++);
          offset.applyQuaternion(inverse).divideScalar(radius).toArray(disks, base);
          disks[base + 3] = group.scale.x / radius;
          if (count === capacity) break;
        }
        counts.setComponent(i, count);
      }
    },
  };
}

export const eclipseShader = /* glsl */ `
  uniform vec2 eclipseCount;
  uniform vec2 eclipseStar[2];
  uniform vec4 eclipseDisk[${2 * capacity}];

  // Project both disks onto the plane through the blocker, normal to
  // the incoming ray. Only partial overlap needs circular segment areas.
  float visibleDisk(float d2, float r, float s) {
    if (d2 >= (r+s)*(r+s)) return 1.;
    if (d2 <= (r-s)*(r-s)) return r >= s ? 0. : 1. - (r*r)/(s*s);
    float d = sqrt(d2);
    float x = .5 * (d2 + (s-r)*(s+r)) / d;
    float y = d - x;
    float h = sqrt(max(0., (s-x)*(s+x)));
    float area = s*s*atan(h,x) + r*r*atan(h,y) - d*h;
    return clamp(1. - area / (3.14159265*s*s), 0., 1.);
  }

  // Projected stellar radius grows with the separation from the blocker.
  // Match the variance of a pixel box with a circular filter, keeping the
  // physical blocker size unchanged even for subpixel moons.
  float filteredDisk(float d2, float r, float projectedStar, float pixelSize) {
    return visibleDisk(d2, r, sqrt(projectedStar*projectedStar + pixelSize*pixelSize/3.));
  }

  float eclipseVisibility(vec3 p, vec3 sun, int source, float pixelSize) {
    int count = int(eclipseCount[source]);
    if (count == 0) return 1.;
    vec2 star = eclipseStar[source];
    vec3 ray = sun - p * star.x;
    float invLength = inversesqrt(dot(ray,ray));
    ray *= invLength;
    float visible = 1.;
    for (int j = 0; j < count; ++j) {
      vec4 disk = eclipseDisk[source * ${capacity} + j];
      vec3 delta = disk.xyz - p;
      float depth = dot(delta,ray);
      if (depth <= 0.) continue;
      vec3 impact = cross(delta,ray);
      visible *= filteredDisk(dot(impact,impact), disk.w, depth * star.y * invLength, pixelSize);
      if (visible <= 0.) break;
    }
    return visible;
  }
`;
