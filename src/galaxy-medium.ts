// The same spatial model serves the galaxy camera, the local sky and the lensed panorama.
export const galacticMedium = /* glsl */ `
  uniform highp sampler3D formationRegions;
  uniform vec3 formationSpan;

  const vec3 galaxyExtent = vec3(76000.0, 14500.0, 76000.0);
  const vec3 dustExtinction = vec3(1.45, 2.2, 3.25);
  const float inverseReferenceLength = 1.0 / 48000.0;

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

  vec4 cellHash(vec4 cell) {
    vec4 seed = fract(cell * 0.1031);
    seed *= seed + 33.33;
    return fract(seed * (seed + seed));
  }

  float cloudDensity(vec3 point) {
    vec3 cell = floor(point);
    vec3 f = smoothstep(0.0, 1.0, fract(point));
    float key = dot(cell, vec3(1.0, 73.0, 137.0));
    vec4 xy = key + vec4(0.0, 1.0, 73.0, 74.0);
    vec4 layer = mix(cellHash(xy), cellHash(xy + 137.0), f.z);
    return mix(mix(layer.x, layer.y, f.x), mix(layer.z, layer.w, f.x), f.y);
  }

  // R is the stellar disk, G is the bulge, B is young populations, A is dust.
  vec4 galaxyDensity(vec3 point) {
    float radius = length(point.xz);
    float edge = 1.0 - smoothstep(44000.0, 63000.0, radius);
    float disk = exp(-radius / 21500.0) * edge;
    float altitude = abs(point.y);
    vec3 core = point / vec3(7200.0, 2850.0, 7200.0);
    vec2 oldStars = vec2(disk * exp(-altitude / 1850.0), exp(-0.5 * dot(core, core)));
    // These thin components are negligible several scale heights above the disk.
    if (disk == 0.0 || altitude > 11000.0) return vec4(oldStars, 0.0, 0.0);
    float phase = atan(point.z, point.x + 0.001) - 1.65 * log(1.0 + radius / 3600.0);
    float crest = 0.5 + 0.5 * cos(4.0 * phase);
    float arm = 0.24 + 0.76 * crest * crest;
    vec3 uv = point / formationSpan + 0.5;
    float tracer = 0.0;
    if (all(greaterThanEqual(uv, vec3(0.0))) && all(lessThanEqual(uv, vec3(1.0)))) {
      tracer = texture(formationRegions, uv).r;
    }
    float cloud = cloudDensity(point * vec3(0.0014, 0.0038, 0.0014));
    float fine = cloudDensity(point * vec3(0.0054, 0.011, 0.0054));
    float clump = smoothstep(0.2, 0.84, 0.76 * cloud + 0.24 * fine);
    float young = disk * (arm + tracer * 1.8) * exp(-altitude / 700.0) * (0.35 + clump * 1.35);
    float dust = disk * (arm + tracer * 0.48)
      * exp(-abs(point.y + 160.0 * (cloud - 0.5)) / 435.0) * (0.12 + 5.3 * clump * clump);
    return vec4(oldStars, young, dust);
  }

  vec3 attenuationToStar(vec3 observer, vec3 ray, float distance, int steps) {
    vec2 span = galaxyInterval(observer, ray, distance);
    float segment = (span.y - span.x) / float(steps);
    float dust = 0.0;
    if (segment > 0.0) {
      for (int i = 0; i < 6; i++) {
        if (i >= steps) break;
        vec3 point = observer + ray * (span.x + (float(i) + 0.5) * segment);
        dust += galaxyDensity(point).a;
      }
    }
    return exp(-dustExtinction * (dust * segment * inverseReferenceLength));
  }

  vec3 galaxyRadiance(vec3 observer, vec3 ray, int steps) {
    vec2 span = galaxyInterval(observer, ray, 850000.0);
    float stepLength = (span.y - span.x) / float(steps);
    vec3 light = vec3(0.0);
    vec3 transmission = vec3(1.0);
    if (stepLength > 0.0) {
      for (int i = 0; i < 12; i++) {
        if (i >= steps) break;
        vec3 point = observer + ray * (span.x + (float(i) + 0.5) * stepLength);
        vec4 density = galaxyDensity(point);
        vec3 opticalDepth = dustExtinction * (density.a * stepLength * inverseReferenceLength);
        vec3 through = exp(-opticalDepth);
        vec3 meanThrough = (1.0 - through) / max(opticalDepth, vec3(0.00001));
        meanThrough = mix(vec3(1.0), meanThrough, step(vec3(0.00010), opticalDepth));
        vec3 emission = density.r * vec3(0.16, 0.19, 0.24)
          + density.g * vec3(1.75, 1.21, 0.78)
          + density.b * vec3(0.64, 0.73, 0.94);
        light += transmission * meanThrough * emission * (stepLength * inverseReferenceLength);
        transmission *= through;
      }
    }
    return light + transmission * vec3(0.0025, 0.0032, 0.007);
  }
`;
