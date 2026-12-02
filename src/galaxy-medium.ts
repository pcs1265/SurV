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

  float filteredCloud(vec3 point, vec3 footprint) {
    float width = length(footprint);
    if (width >= 1.5) return 0.5;
    return mix(cloudDensity(point), 0.5, smoothstep(0.5, 1.5, width));
  }

  // R is the stellar disk, G is the bulge, B is young populations, A is dust.
  vec4 galaxyDensity(vec3 point, vec3 footprint) {
    float radius = length(point.xz);
    float edge = 1.0 - smoothstep(44000.0, 63000.0, radius);
    float disk = exp(-radius / 24300.0) * edge;
    float altitude = abs(point.y);
    vec2 bulgePlane = vec2(dot(point.xz, vec2(0.89, 0.46)), dot(point.xz, vec2(-0.46, 0.89)));
    vec3 bulge = vec3(bulgePlane / vec2(5900.0, 4900.0), point.y / 2250.0);
    vec2 oldStars = vec2(disk * exp(-altitude / 1850.0), exp(-0.5 * dot(bulge, bulge)));
    // These thin components are negligible several scale heights above the disk.
    if (disk == 0.0 || altitude > 11000.0) return vec4(oldStars, 0.0, 0.0);
    float angle = atan(point.z, point.x + 0.001);
    float winding = angle - 1.65 * log(1.0 + radius / 3600.0);
    float phase = 4.0 * winding + 0.72 * sin(3.0 * angle + radius / 7600.0);
    float armFade = smoothstep(2300.0, 9400.0, radius);
    // Two brighter arms and weaker branches break the symmetry of the four spiral ridges.
    float primary = 0.5 + 0.5 * cos(2.0 * winding + 0.4);
    float crest = 0.5 + 0.5 * cos(phase);
    float armStrength = mix(0.47, 1.28, primary) * (0.86 + 0.14 * cos(angle - radius / 8100.0));
    float arm = mix(0.38, armStrength * crest * crest * mix(crest, 1.0, primary), armFade);
    float dustCrest = 0.5 + 0.5 * cos(phase - 0.75);
    float dustLane = mix(0.45, armStrength * dustCrest * dustCrest, armFade);
    vec3 uv = point / formationSpan + 0.5;
    float tracer = 0.0;
    if (all(greaterThanEqual(uv, vec3(0.0))) && all(lessThanEqual(uv, vec3(1.0)))) {
      tracer = texture(formationRegions, uv).r;
    }
    vec3 cloudFrequency = vec3(0.00072, 0.0021, 0.00072);
    vec3 fineFrequency = vec3(0.0054, 0.011, 0.0054);
    float cloud = filteredCloud(point * cloudFrequency, footprint * cloudFrequency);
    float fine = filteredCloud(point * fineFrequency, footprint * fineFrequency);
    float clump = smoothstep(0.18, 0.82, 0.8 * cloud + 0.2 * fine);
    float young = disk * (0.065 + arm * 2.1 + tracer * 1.6)
      * exp(-altitude / 620.0) * (0.55 + clump * 1.45);
    float dust = disk * (0.11 + dustLane + tracer * 0.48)
      * exp(-abs(point.y + 230.0 * (cloud - 0.5)) / 385.0) * (0.18 + 7.2 * clump * clump);
    return vec4(oldStars, young, dust);
  }

  // Compress altitude away from the midplane so the thin disk gets tighter
  // samples. Nearly horizontal rays use uniform distance through the disk.
  const float diskSampleHeight = 700.0;

  vec2 altitudeRange(vec3 observer, vec3 ray, vec2 span) {
    return asinh((observer.y + ray.y * span) / diskSampleHeight);
  }

  float sampleDistance(vec3 observer, vec3 ray, vec2 span, vec2 altitudes, float fraction) {
    if (fraction >= 1.0) return span.y;
    float uniformDistance = mix(span.x, span.y, fraction);
    float slope = abs(ray.y);
    if (slope <= 0.001) return uniformDistance;
    float altitude = sinh(mix(altitudes.x, altitudes.y, fraction)) * diskSampleHeight;
    float diskDistance = clamp((altitude - observer.y) / ray.y, span.x, span.y);
    return mix(uniformDistance, diskDistance, smoothstep(0.001, 0.003, slope));
  }

  vec3 attenuationToStar(vec3 observer, vec3 ray, float distance) {
    const int steps = 8;
    vec2 span = galaxyInterval(observer, ray, distance);
    float dust = 0.0;
    if (span.y > span.x) {
      vec2 altitudes = altitudeRange(observer, ray, span);
      float start = span.x;
      for (int i = 0; i < steps; i++) {
        float end = sampleDistance(observer, ray, span, altitudes, float(i + 1) / float(steps));
        float segment = end - start;
        vec3 point = observer + ray * (0.5 * (start + end));
        dust += galaxyDensity(point, ray * segment).a * segment;
        start = end;
      }
    }
    return exp(-dustExtinction * (dust * inverseReferenceLength));
  }

  vec3 galaxyRadiance(vec3 observer, vec3 ray) {
    const int steps = 20;
    vec2 span = galaxyInterval(observer, ray, 850000.0);
    vec3 light = vec3(0.0);
    vec3 transmission = vec3(1.0);
    if (span.y > span.x) {
      vec2 altitudes = altitudeRange(observer, ray, span);
      float start = span.x;
      for (int i = 0; i < steps; i++) {
        float end = sampleDistance(observer, ray, span, altitudes, float(i + 1) / float(steps));
        float stepLength = end - start;
        vec3 point = observer + ray * (0.5 * (start + end));
        vec4 density = galaxyDensity(point, ray * stepLength);
        start = end;
        vec3 opticalDepth = dustExtinction * (density.a * stepLength * inverseReferenceLength);
        vec3 through = exp(-opticalDepth);
        vec3 meanThrough = (1.0 - through) / max(opticalDepth, vec3(0.00001));
        meanThrough = mix(vec3(1.0), meanThrough, step(vec3(0.00010), opticalDepth));
        vec3 emission = density.r * vec3(0.105, 0.126, 0.19)
          + density.g * vec3(1.34, 0.84, 0.48)
          + density.b * vec3(0.61, 0.92, 1.72);
        light += transmission * meanThrough * emission * (stepLength * inverseReferenceLength);
        transmission *= through;
      }
    }
    return light + transmission * vec3(0.0025, 0.0032, 0.007);
  }
`;
