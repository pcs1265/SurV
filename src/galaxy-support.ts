// Shared geometric support for integration and low-resolution reconstruction.
export const galaxySupport = /* glsl */ `
  const vec3 galaxyExtent = vec3(76000.0, 14500.0, 76000.0);

  vec2 galaxyInterval(vec3 observer, vec3 ray, float farLimit) {
    vec3 p = observer / galaxyExtent;
    vec3 v = ray / galaxyExtent;
    float a = dot(v, v);
    float b = dot(p, v);
    float determinant = b * b - a * (dot(p, p) - 1.0);
    if (determinant <= 0.0) return vec2(0.0);
    float span = sqrt(determinant);
    float near = max(0.0, (-b - span) / a);
    return vec2(near, max(near, min(farLimit, (-b + span) / a)));
  }

  // Reject rays that cannot reach the radial support of any modeled density.
  // The original quadrature interval and nodes are unchanged on surviving rays.
  // A guard scales with coordinate magnitude to make boundary tests conservative.
  bool missesRadialSupport(vec3 observer, vec3 ray, vec2 span, float radius) {
    vec2 direction = ray.xz;
    float speedSquared = dot(direction, direction);
    float closest = speedSquared > 0.0
      ? clamp(-dot(observer.xz, direction) / speedSquared, span.x, span.y) : span.x;
    vec2 point = observer.xz + direction * closest;
    float guard = 2.0 + 0.00001 * max(
      max(abs(observer.x), abs(observer.z)),
      max(abs(direction.x), abs(direction.y)) * max(abs(span.x), abs(span.y)));
    float outer = radius + guard;
    return dot(point, point) >= outer * outer;
  }

`;
