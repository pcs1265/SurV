// The same spatial model serves the galaxy camera, the local sky and the lensed panorama.
export const galacticMedium = /* glsl */ `
  uniform highp sampler3D formationRegions;
  uniform vec3 formationSpan;
  uniform sampler2D spiralArms;
  uniform float inverseArmSpan;
  uniform float armTexelsPerLightYear;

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

  float verticalDensity(float height, float halfSpan, float scaleHeight) {
    if (halfSpan < 0.01 * scaleHeight) return exp(-abs(height) / scaleHeight);
    // Integrate the exponential along the whole step, splitting at the midplane if crossed.
    float low = (height - halfSpan) / scaleHeight;
    float high = (height + halfSpan) / scaleHeight;
    float lowerColumn = sign(low) * (1.0 - exp(-abs(low)));
    float upperColumn = sign(high) * (1.0 - exp(-abs(high)));
    return (upperColumn - lowerColumn) * (0.5 * scaleHeight / halfSpan);
  }

  float dustFilaments(vec2 point, float radius, vec2 dustPath, float pixelWidth) {
    const float referenceRadius = 23000.0;
    vec2 radial = point / radius;
    vec2 tangent = vec2(-radial.y, radial.x);
    float winding = 1.85 * log(1.0 + radius / 5500.0);
    float shear = 1.85 / (radius + 5500.0);
    float warp = 0.0034 * sin(radius / 650.0 + 2.0 * radial.y)
      + 0.0012 * sin(radius / 210.0 + radial.x);
    float cosine = cos(winding + warp);
    float sine = sin(winding + warp);
    // Undo the winding before stretching noise along the arm. Using a unit circle keeps it continuous.
    vec2 phase = vec2(cosine * radial.x + sine * radial.y, cosine * radial.y - sine * radial.x);
    float radialWidth = max(pixelWidth, abs(dot(radial, dustPath)));
    vec2 phaseGradient = tangent / radius - shear * radial;
    float phaseWidth = referenceRadius * max(pixelWidth * length(phaseGradient), abs(dot(phaseGradient, dustPath)));
    float strands = filteredCloud(vec3(radius / 510.0, phase * (referenceRadius / 172.0)),
      vec3(radialWidth / 510.0, phaseWidth / 172.0, 0.0));
    float wisps = filteredCloud(vec3(radius / 230.0, phase * (referenceRadius / 75.0)) + vec3(17.3, 23.0, -11.6),
      vec3(radialWidth / 230.0, phaseWidth / 75.0, 0.0));
    // Broad ramps feather the edge of each filament and go neutral at the filtered mean.
    float dense = smoothstep(0.21, 0.79, strands) - 0.5;
    float fringe = smoothstep(0.24, 0.76, wisps) - 0.5;
    return 0.58 * dense + 0.24 * fringe;
  }

  float resolvedDustContrast(vec3 observer, vec3 ray, vec2 span, float pixelAngle) {
    float slope = abs(ray.y);
    if (slope <= 0.30) return 0.0;
    float midplane = -observer.y / ray.y;
    float pixelWidth = midplane * pixelAngle;
    if (midplane < span.x || midplane > span.y || midplane >= 70000.0 || pixelWidth >= 135.0) return 0.0;
    vec2 point = observer.xz + ray.xz * midplane;
    float radius = length(point);
    if (radius <= 3500.0 || radius >= 0.5 / inverseArmSpan) return 0.0;

    // The fine structure occupies a thin layer. Evaluate it once where the ray meets the disk.
    vec2 dustPath = ray.xz * (275.0 / slope);
    float lod = log2(max(1.0, max(pixelWidth, length(dustPath)) * armTexelsPerLightYear));
    float lane = textureLod(spiralArms, point * inverseArmSpan + 0.5, lod).g;
    if (lane <= 0.012) return 0.0;
    float detail = smoothstep(0.30, 0.66, slope) * smoothstep(3500.0, 6000.0, radius)
      * (1.0 - smoothstep(42000.0, 70000.0, midplane)) * (1.0 - smoothstep(48.0, 135.0, pixelWidth));
    return detail * smoothstep(0.012, 0.075, lane) * dustFilaments(point, radius, dustPath, pixelWidth);
  }

  // R is the stellar disk, G is the bulge, B is young populations, A is dust.
  vec4 galaxyDensity(vec3 point, vec3 segment, float planarHalfSpan, float pixelWidth, float dustContrast, bool dustOnly) {
    float altitude = abs(point.y);
    float halfSpan = 0.5 * abs(segment.y);
    // Star extinction needs only dust, not stellar emission. Apply the same
    // existing altitude cutoff before any texture fetch or emission work.
    if (dustOnly && altitude - halfSpan > 11000.0) return vec4(0.0);
    float radius = length(point.xz);
    if (radius >= 0.5 / inverseArmSpan) return vec4(0.0);
    // Average the density over the part of the spiral a pixel and a ray step cover.
    float planarWidth = max(pixelWidth, planarHalfSpan);
    float level = log2(max(1.0, planarWidth * armTexelsPerLightYear));
    vec4 arms = textureLod(spiralArms, point.xz * inverseArmSpan + 0.5, level);
    float disk = exp(-radius / 28600.0);
    vec2 oldStars = vec2(0.0);
    if (!dustOnly) {
      vec2 bulgePlane = vec2(dot(point.xz, vec2(0.89, 0.46)), dot(point.xz, vec2(-0.46, 0.89)));
      vec3 bulge = vec3(bulgePlane / vec2(5900.0, 4900.0), point.y / 2250.0);
      oldStars = vec2(disk * arms.a * verticalDensity(point.y, halfSpan, 1850.0), exp(-0.5 * dot(bulge, bulge)));
    }
    // These thin components are negligible several scale heights above the disk.
    if (altitude - halfSpan > 11000.0) return vec4(oldStars, 0.0, 0.0);
    float innerDisk = 1.0 - smoothstep(1100.0, 7300.0, radius);
    vec3 uv = point / formationSpan + 0.5;
    float tracer = 0.0;
    if (all(greaterThanEqual(uv, vec3(0.0))) && all(lessThanEqual(uv, vec3(1.0)))) {
      tracer = texture(formationRegions, uv).r;
    }
    vec3 cloudFrequency = vec3(0.00072, 0.0021, 0.00072);
    vec3 fineFrequency = vec3(0.0054, 0.011, 0.0054);
    vec3 footprint = max(abs(segment), vec3(pixelWidth, 0.0, pixelWidth));
    float cloud = filteredCloud(point * cloudFrequency, footprint * cloudFrequency);
    float fine = filteredCloud(point * fineFrequency, footprint * fineFrequency);
    float clump = 0.68 * cloud + 0.32 * fine;
    float young = 0.0;
    if (!dustOnly) {
      young = disk * (0.11 * arms.a + innerDisk * 0.56 + arms.r * 2.65 + tracer * 1.08)
        * verticalDensity(point.y, halfSpan, 620.0) * (0.94 + clump * 0.65);
      young += disk * arms.b * 2.9 * verticalDensity(point.y, halfSpan, 460.0);
    }
    float lane = arms.g * (1.0 + dustContrast);
    float dust = disk * (0.11 * arms.a + innerDisk * 0.45 + lane * 3.4 + tracer * 0.48)
      * verticalDensity(point.y + 140.0 * (cloud - 0.5), halfSpan, 385.0) * (0.62 + 1.83 * clump);
    return vec4(oldStars, young, dust);
  }

  // Compress altitude away from the midplane so the thin disk gets tighter
  // samples. Nearly horizontal rays use uniform distance through the disk.
  const float diskSampleHeight = 700.0;

  vec2 altitudeRange(vec3 observer, vec3 ray, vec2 span) {
    return asinh((observer.y + ray.y * span) / diskSampleHeight);
  }

  // These depend on the ray, not the integration sample. Keep the original
  // hyperbolic sampling positions without re-evaluating the slope and blend.
  struct GalaxyRaySampling {
    float diskBlend;
    float inverseSlope;
    float planarHalfScale;
  };

  GalaxyRaySampling galaxyRaySampling(vec3 ray) {
    float slope = abs(ray.y);
    return GalaxyRaySampling(smoothstep(0.006, 0.065, slope),
      slope > 0.006 ? 1.0 / ray.y : 0.0, 0.5 * length(ray.xz));
  }

  float sampleDistance(float observerHeight, vec2 span, vec2 altitudes,
    GalaxyRaySampling sampling, float fraction) {
    if (fraction >= 1.0) return span.y;
    float uniformDistance = mix(span.x, span.y, fraction);
    if (sampling.diskBlend <= 0.0) return uniformDistance;
    float altitude = sinh(mix(altitudes.x, altitudes.y, fraction)) * diskSampleHeight;
    float diskDistance = clamp((altitude - observerHeight) * sampling.inverseSlope, span.x, span.y);
    return mix(uniformDistance, diskDistance, sampling.diskBlend);
  }

  float dustColumnToStar(vec3 observer, vec3 ray, float distance) {
    const int steps = 8;
    vec2 span = galaxyInterval(observer, ray, distance);
    float dust = 0.0;
    if (span.y > span.x) {
      vec2 altitudes = altitudeRange(observer, ray, span);
      GalaxyRaySampling sampling = galaxyRaySampling(ray);
      float start = span.x;
      for (int i = 0; i < steps; i++) {
        float end = sampleDistance(observer.y, span, altitudes, sampling, float(i + 1) / float(steps));
        float segment = end - start;
        vec3 point = observer + ray * (0.5 * (start + end));
        dust += galaxyDensity(point, ray * segment, abs(segment) * sampling.planarHalfScale, 0.0, 0.0, true).a * segment;
        start = end;
      }
    }
    return dust * inverseReferenceLength;
  }

  vec3 attenuationToStar(vec3 observer, vec3 ray, float distance) {
    return exp(-dustExtinction * dustColumnToStar(observer, ray, distance));
  }

  // The reference correction clamps every channel to 0.04. A normalized
  // column of 3 already exceeds that extinction in the least absorbed band.
  const float referenceColumnRange = 3.0;

  vec2 encodeReferenceColumn(float column) {
    float code = floor(clamp(column / referenceColumnRange, 0.0, 1.0) * 65535.0 + 0.5);
    return vec2(floor(code / 256.0), mod(code, 256.0)) / 255.0;
  }

  vec3 decodeReferenceTransmission(vec2 encoded) {
    float column = dot(encoded, vec2(65280.0, 255.0)) * (referenceColumnRange / 65535.0);
    return exp(-dustExtinction * column);
  }

  vec3 galaxyRadiance(vec3 observer, vec3 ray, float pixelAngle, bool mapView) {
    int steps = mapView ? 32 : 20;
    vec2 span = galaxyInterval(observer, ray, 850000.0);
    vec3 light = vec3(0.0);
    vec3 transmission = vec3(1.0);
    if (span.y > span.x) {
      vec2 altitudes = altitudeRange(observer, ray, span);
      float dustContrast = 0.0;
      if (mapView) {
        // Sample the disk at fixed galactic heights on oblique views. A grazing ray
        // still distributes samples along its clipped path through the disk.
        float anchored = smoothstep(0.06, 0.24, abs(ray.y));
        float endHeight = sign(ray.y) * galaxyExtent.y;
        float limit = asinh(endHeight / diskSampleHeight);
        altitudes = mix(altitudes, vec2(-limit, limit), anchored);
        dustContrast = resolvedDustContrast(observer, ray, span, pixelAngle);
      }
      GalaxyRaySampling sampling = galaxyRaySampling(ray);
      float start = span.x;
      for (int i = 0; i < steps; i++) {
        float end = sampleDistance(observer.y, span, altitudes, sampling, float(i + 1) / float(steps));
        float stepLength = end - start;
        float midpoint = 0.5 * (start + end);
        start = end;
        if (stepLength <= 0.0) continue;
        vec3 point = observer + ray * midpoint;
        vec4 density = galaxyDensity(point, ray * stepLength, stepLength * sampling.planarHalfScale, midpoint * pixelAngle, dustContrast, false);
        vec3 opticalDepth = dustExtinction * (density.a * stepLength * inverseReferenceLength);
        vec3 through = exp(-opticalDepth);
        vec3 meanThrough = (1.0 - through) / max(opticalDepth, vec3(0.00001));
        meanThrough = mix(vec3(1.0), meanThrough, step(vec3(0.00010), opticalDepth));
        vec3 emission = density.r * vec3(0.33, 0.34, 0.42)
          + density.g * vec3(1.34, 0.84, 0.48)
          + density.b * vec3(0.61, 0.92, 1.72);
        light += transmission * meanThrough * emission * (stepLength * inverseReferenceLength);
        transmission *= through;
      }
    }
    // Empty sightlines emit no light. A decorative blue floor becomes visible
    // as a false sky glow when camera exposure increases.
    return light;
  }
`;
