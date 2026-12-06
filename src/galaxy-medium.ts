// The same spatial model serves the galaxy camera, the local sky and the lensed panorama.
export const galacticMedium = /* glsl */ `
  uniform highp sampler3D formationRegions;
  uniform highp sampler3D broadNoise;
  uniform highp sampler3D bulgeDensityField;
  uniform vec3 bulgeInverseExtent;
  uniform vec3 bulgeUvScale;
  uniform vec3 bulgeUvOffset;
  uniform vec3 broadNoiseMin;
  uniform vec3 broadNoiseInverseSize;
  uniform vec3 formationSpan;
  uniform sampler2D spiralArms;
  uniform highp sampler2D radialDensity;
  uniform vec2 radialLutUv;
  uniform highp sampler2D barLaneDensity;
  uniform vec2 barLaneExtent;
  uniform vec2 barLaneUvScale;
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

  // Warp is bounded by 850 ly and the dust-only vertical support test
  // rejects cells whose nearest altitude exceeds 10500 ly. If both ends
  // of a ray lie entirely above/below this support, all its cells are zero.
  bool missesDustHeight(vec3 observer, vec3 ray, vec2 span) {
    vec2 y = observer.y + ray.y * span;
    float guard = 2.0 + 0.00001 * max(abs(observer.y),
      abs(ray.y) * max(abs(span.x), abs(span.y)));
    float outer = 11350.0 + guard;
    return min(y.x, y.y) > outer || max(y.x, y.y) < -outer;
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

  const vec3 broadFrequency = vec3(0.00043, 0.0018, 0.00043);
  const vec3 cloudFrequency = vec3(0.0016, 0.0040, 0.0016);
  const vec3 fineFrequency = vec3(0.0054, 0.011, 0.0054);

  // These parts of the reconstruction footprint depend only on the ray,
  // not the current integration cell. Keep the same filter and noise field.
  struct GalaxyRayFilter {
    float longitudinalWidth;
    vec3 noiseWidthSquared;
    float pointMipLevel;
    vec3 pointNoiseBlend;
  };

  GalaxyRayFilter galaxyRayFilter(vec3 ray) {
    float bandwidth = mix(1000.0, 300.0, smoothstep(0.12, 0.70, abs(ray.y)));
    vec3 longitudinal = ray * (2.0 * bandwidth);
    vec3 squared = longitudinal * longitudinal;
    float longitudinalWidth = bandwidth * length(ray.xz);
    vec3 noiseWidthSquared = vec3(
      dot(squared, broadFrequency * broadFrequency),
      dot(squared, cloudFrequency * cloudFrequency),
      dot(squared, fineFrequency * fineFrequency));
    // A point-source ray has no transverse pixel cone. Its mip level and
    // all three turbulence filter weights remain constant for every cell.
    float pointMipLevel = log2(max(1.0, longitudinalWidth * armTexelsPerLightYear));
    vec3 pointNoiseBlend = smoothstep(vec3(0.5), vec3(1.5), sqrt(noiseWidthSquared));
    return GalaxyRayFilter(longitudinalWidth, noiseWidthSquared, pointMipLevel, pointNoiseBlend);
  }

  // The broad octave's eight lattice corners are precomputed. Warping
  // the fractional coordinate by the original smoothstep allows a single
  // trilinear fetch to replace the eight hashes and seven interpolations.
  float broadCloudWithBlend(vec3 point, float blend) {
    if (blend >= 1.0) return 0.5;
    vec3 noisePoint = point * broadFrequency;
    vec3 cell = floor(noisePoint);
    vec3 coordinate = (cell - broadNoiseMin + smoothstep(0.0, 1.0, fract(noisePoint)) + 0.5) * broadNoiseInverseSize;
    float value = textureLod(broadNoise, coordinate, 0.0).r;
    return mix(value, 0.5, blend);
  }

  float filteredBroadCloud(vec3 point, float longitudinalSquared, float pixelSquared) {
    float squared = longitudinalSquared + pixelSquared * dot(broadFrequency, broadFrequency);
    if (squared >= 2.25) return 0.5;
    return broadCloudWithBlend(point, smoothstep(0.5, 1.5, sqrt(squared)));
  }

  float cloudWithBlend(vec3 point, vec3 frequency, float blend) {
    if (blend >= 1.0) return 0.5;
    return mix(cloudDensity(point * frequency), 0.5, blend);
  }

  float filteredCloud(vec3 point, vec3 frequency, float longitudinalSquared, float pixelSquared) {
    // Adding transverse width can only increase the filter footprint.
    // For normalized rays the two higher-frequency octaves are already
    // fully filtered by the longitudinal bandwidth. Keep the general
    // formula for degenerate/non-unit directions as well.
    float squared = longitudinalSquared + pixelSquared * dot(frequency, frequency);
    if (squared >= 2.25) return 0.5;
    return cloudWithBlend(point, frequency, smoothstep(0.5, 1.5, sqrt(squared)));
  }

  // Stable evaluation of 1-exp(-x), including tiny columns.
  float oneMinusExp(float x) {
    return x < 0.01 ? x * (1.0 - x * (0.5 - x / 6.0)) : 1.0 - exp(-x);
  }

  // Reuse the already computed exp(-x) in the radiative transfer integral.
  // Retain the existing small-x polynomial to avoid cancellation.
  float oneMinusTransmission(float x, float through) {
    return x < 0.01 ? x * (1.0 - x * (0.5 - x / 6.0)) : 1.0 - through;
  }

  // Callers normalize altitude and cell width by the common disk flare
  // once. Each population then only needs its constant reciprocal scale height.
  float verticalDensity(float height, float halfSpan, float inverseScaleHeight) {
    float h = abs(height) * inverseScaleHeight;
    float w = halfSpan * inverseScaleHeight;
    if (w < 0.00001) return exp(-h);
    // Integrate the exponential exactly on either side of the disk.
    // Avoid subtracting two nearly equal, saturated column primitives.
    if (h >= w) return exp(-(h - w)) * oneMinusExp(2.0 * w) / (2.0 * w);
    return (oneMinusExp(w + h) + oneMinusExp(w - h)) / (2.0 * w);
  }

  // Each component is a volume emissivity or extinction density, in
  // common relative units per reference path length. The arm texture stores
  // spatial surface-density priors; vertical profiles turn them into volumes.
  struct GalaxyDensity {
    float oldDisk;
    float bulge;
    float young;
    float ionized;
    float dust;
  };

  GalaxyDensity galaxyDensity(vec3 point, float halfSpan, GalaxyRayFilter rayFilter,
    float pixelWidth, bool dustOnly) {
    GalaxyDensity result = GalaxyDensity(0.0, 0.0, 0.0, 0.0, 0.0);
    float radius = length(point.xz);
    if (radius >= 0.5 / inverseArmSpan) return result;
    // The dust/young/ionized fields are exactly zero beyond the edge.
    // Do not omit the old stellar disk or bulge, which extend farther.
    if (dustOnly && radius >= 69000.0) return result;
    float warp = 850.0 * smoothstep(31000.0, 66000.0, radius)
      * point.z / max(1.0, radius);
    float altitude = point.y - warp;
    bool noDustOrYoung = radius >= 69000.0 || abs(altitude) - halfSpan > 10500.0;
    if (dustOnly && noDustOrYoung) return result;
    // Keep the underlying filtered field independent of quadrature spacing.
    // A finite longitudinal reconstruction bandwidth regularizes unresolved
    // cloud structure on long, nearly in-plane rays. The pixel cone is a
    // separate transverse filter. Increasing steps now converges to the same
    // field, instead of changing the field by selecting a different mip.
    float longitudinalWidth = rayFilter.longitudinalWidth;
    float level = rayFilter.pointMipLevel;
    if (!dustOnly) {
      float planarWidth = length(vec2(pixelWidth, longitudinalWidth));
      level = log2(max(1.0, planarWidth * armTexelsPerLightYear));
    }
    vec4 arms = textureLod(spiralArms, point.xz * inverseArmSpan + 0.5, level);
    vec2 barPlane = vec2(dot(point.xz, vec2(0.22, 0.9755)),
      dot(point.xz, vec2(-0.9755, 0.22)));
    // RGBA = old disk, young disk, diffuse dust, reciprocal disk flare.
    // The table has endpoint samples and is independent of camera/filter.
    vec4 radial = textureLod(radialDensity, vec2(radius * radialLutUv.x + radialLutUv.y, 0.5), 0.0);
    float inverseFlare = radial.a;
    float normalizedAltitude = altitude * inverseFlare;
    float normalizedHalfSpan = halfSpan * inverseFlare;
    if (!dustOnly) {
      // Separate thin and thick stellar disks. Scale heights (~0.28 and
      // 0.9 kpc) are illustrative Milky Way-like values, not fitted data.
      float thin = verticalDensity(normalizedAltitude, normalizedHalfSpan, 1.0 / 920.0);
      float thick = verticalDensity(normalizedAltitude, normalizedHalfSpan, 1.0 / 2900.0);
      result.oldDisk = radial.r * arms.a
        * (5.4 * thin + 0.48 * thick) * inverseFlare;
      // Logarithmic positive-octant 3D field for the same triaxial bar
      // and compact nucleus. Keep the analytic thin-disk cell averages.
      vec3 bulgeUv = sqrt(abs(vec3(barPlane, point.y)) * bulgeInverseExtent)
        * bulgeUvScale + bulgeUvOffset;
      result.bulge = exp2(textureLod(bulgeDensityField, bulgeUv, 0.0).r);
    }

    if (noDustOrYoung) return result;
    float radialYoung = radial.g;
    float edge = 1.0 - smoothstep(61000.0, 69000.0, radius);
    vec3 uv = point / formationSpan + 0.5;
    float tracer = 0.0;
    if (all(greaterThanEqual(uv, vec3(0.0))) && all(lessThanEqual(uv, vec3(1.0)))) {
      tracer = textureLod(formationRegions, uv, 0.0).r;
    }
    // Hierarchical molecular cloud turbulence, attenuated by the actual
    // ray footprint. No screen-dependent or observer-dependent noise phase.
    float pixelSquared = pixelWidth * pixelWidth;
    float broad = dustOnly
      ? broadCloudWithBlend(point, rayFilter.pointNoiseBlend.x)
      : filteredBroadCloud(point, rayFilter.noiseWidthSquared.x, pixelSquared);
    float cloud = 0.5, fine = 0.5;
    // Every component of fineFrequency is larger than cloudFrequency.
    // If the longitudinal footprint alone removes the middle octave,
    // it also removes the fine octave for every transverse footprint.
    // In particular this holds for all normalized ray directions.
    if (rayFilter.noiseWidthSquared.y < 2.25) {
      if (dustOnly) {
        cloud = cloudWithBlend(point, cloudFrequency, rayFilter.pointNoiseBlend.y);
        fine = cloudWithBlend(point, fineFrequency, rayFilter.pointNoiseBlend.z);
      } else {
        cloud = filteredCloud(point, cloudFrequency, rayFilter.noiseWidthSquared.y, pixelSquared);
        fine = filteredCloud(point, fineFrequency, rayFilter.noiseWidthSquared.z, pixelSquared);
      }
    }
    float turbulence = 0.48 * broad + 0.34 * cloud + 0.18 * fine;
    float molecular = 0.35 + 1.3 * smoothstep(0.25, 0.75, turbulence);

    // Dense molecular filaments must have enough optical depth to appear
    // in absorption even in a face-on view. Low-density gas stays optically thin.
    float barLane = 0.0;
    // Outside this rectangle the original lane is below 7e-16 of
    // peak density (either the radial quartic or transverse Gaussian).
    if (all(lessThanEqual(abs(barPlane), barLaneExtent))) {
      vec2 uvLane = 0.5 + barPlane / barLaneExtent * barLaneUvScale;
      barLane = textureLod(barLaneDensity, uvLane, 0.0).r;
    }
    float laneColumn = arms.g * (38.0 + 92.0 * arms.g) * molecular;
    // A continuous, thin diffuse dust disk attenuates long in-plane paths.
    // A vertical crossing is only a few hundred light years; a midplane
    // sightline can cross tens of thousands. No observer-dependent sky gain.
    float diffuseDust = radial.b * (0.65 + .70 * broad);
    result.dust = edge * (radialYoung * (laneColumn + 15.0 * barLane + 1.7 * tracer)
      + diffuseDust) * verticalDensity(normalizedAltitude + 85.0 * (cloud - 0.5) * inverseFlare,
        normalizedHalfSpan, 1.0 / 310.0) * inverseFlare;

    if (!dustOnly) {
      // Separate hot stellar associations from hydrogen recombination light.
      // The radio-tracer prior is retained rather than replacing catalog data.
      result.young = edge * radialYoung * (0.085 * arms.a + 15.0 * arms.r
        + 5.0 * tracer + 6.0 * arms.b)
        * verticalDensity(normalizedAltitude, normalizedHalfSpan, 1.0 / 440.0) * inverseFlare;
      result.ionized = edge * radialYoung * (57.0 * arms.b + 4.5 * tracer)
        * verticalDensity(normalizedAltitude, normalizedHalfSpan, 1.0 / 175.0) * inverseFlare;
    }
    return result;
  }

  // A continuous two-centre quadrature concentrates samples near the thin
  // disk and dense central bar. Its topology is fixed across adjacent rays.
  // The asinh mapping tends to uniform spacing as its scale grows.
  const float diskSampleHeight = 330.0;

  struct GalaxyRaySampling {
    vec2 diskAltitudes;
    float inverseSlope;
    float diskBlend;
    vec2 centerCoordinates;
    float centerDistance;
    float centerScale;
    float centerBlend;
  };

  GalaxyRaySampling galaxyRaySampling(vec3 observer, vec3 ray, vec2 span) {
    float slope = abs(ray.y);
    float inverseSlope = slope > 0.00005 ? 1.0 / ray.y : 0.0;
    float diskBlend = smoothstep(0.00005, 0.0002, slope);
    vec2 altitudes = vec2(0.0);
    if (diskBlend > 0.0) altitudes = asinh((observer.y + ray.y * span) / diskSampleHeight);
    float closest = 0.0;
    float centerScale = 1.0;
    vec2 centerCoordinates = vec2(0.0);
    float centerBlend = 0.0;
    // The central remapping is exactly disabled above this slope.
    if (slope < 0.13) {
      float planarSpeed = max(0.0001, length(ray.xz));
      closest = -dot(observer.xz, ray.xz) / (planarSpeed * planarSpeed);
      float impact = length(observer.xz + ray.xz * closest);
      centerBlend = 0.35 * (1.0 - smoothstep(0.015, 0.13, slope))
        * (1.0 - smoothstep(4000.0, 18000.0, impact));
      if (centerBlend > 0.0) {
        centerScale = length(vec2(2400.0, impact)) / planarSpeed;
        centerCoordinates = asinh((span - closest) / centerScale);
      }
    }
    return GalaxyRaySampling(altitudes, inverseSlope, diskBlend,
      centerCoordinates, closest, centerScale, centerBlend);
  }

  float sampleDistance(float observerHeight, vec2 span, GalaxyRaySampling sampling, float fraction) {
    if (fraction <= 0.0) return span.x;
    if (fraction >= 1.0) return span.y;
    float distance = mix(span.x, span.y, fraction);
    if (sampling.diskBlend > 0.0) {
      float altitude = sinh(mix(sampling.diskAltitudes.x, sampling.diskAltitudes.y, fraction))
        * diskSampleHeight;
      float diskDistance = clamp((altitude - observerHeight) * sampling.inverseSlope, span.x, span.y);
      distance = mix(distance, diskDistance, sampling.diskBlend);
    }
    if (sampling.centerBlend > 0.0) {
      float centerDistance = sampling.centerDistance + sampling.centerScale
        * sinh(mix(sampling.centerCoordinates.x, sampling.centerCoordinates.y, fraction));
      distance = mix(distance, clamp(centerDistance, span.x, span.y), sampling.centerBlend);
    }
    return distance;
  }

  // Conservative support interval for the ORIGINAL quadrature grid.
  // The convex radial support and dust slab are intersected analytically;
  // cells touching the interval are retained, even if their midpoint is
  // outside. Never resample the clipped interval or change the thin-disk
  // cell widths. Guards cover highp rounding at the support boundaries.
  vec2 radialContributingInterval(vec3 observer, vec3 ray, vec2 span, float radius) {
    vec2 supportSpan = span;
    float coordinateScale = max(max(abs(observer.x), abs(observer.y)), abs(observer.z))
      + max(abs(span.x), abs(span.y)) * max(max(abs(ray.x), abs(ray.y)), abs(ray.z));
    float guard = 8.0 + 0.0001 * coordinateScale;
    float outer = radius + guard;
    vec2 p0 = observer.xz + ray.xz * span.x;
    vec2 p1 = observer.xz + ray.xz * span.y;
    // If both endpoints are inside, the full segment is inside.
    if (max(dot(p0,p0), dot(p1,p1)) > outer * outer) {
      float a = dot(ray.xz, ray.xz);
      // Nearly parallel radial directions are not clipped; this avoids
      // cancellation in the intersection roots for almost-vertical rays.
      if (a >= 0.0001) {
        float closest = -dot(observer.xz, ray.xz) / a;
        vec2 offset = observer.xz + ray.xz * closest;
        float extent = outer * outer - dot(offset, offset);
        if (extent < 0.0) return vec2(span.y, span.x);
        float delta = sqrt(extent / a);
        float distanceGuard = guard * (1.0 + inversesqrt(a));
        supportSpan = vec2(max(supportSpan.x, closest - delta - distanceGuard),
          min(supportSpan.y, closest + delta + distanceGuard));
      }
    }
    return supportSpan;
  }

  vec2 dustHeightInterval(vec3 observer, vec3 ray, vec2 span) {
    if (abs(ray.y) < 0.0001) return span;
    // The existing dust cell test rejects abs(altitude)-halfSpan>10500.
    // The maximum disk warp is 850 ly. Intersect the radial and vertical
    // CELL ranges, not the continuous intervals: a wide cell can touch
    // both supports even when those two intervals do not overlap.
    float guard = 8.0 + 0.0001 * (abs(observer.y)
      + max(abs(span.x), abs(span.y)) * abs(ray.y));
    float height = 11350.0 + guard;
    vec2 crossing = (vec2(-height, height) - observer.y) / ray.y;
    float distanceGuard = guard * (1.0 + 1.0 / abs(ray.y));
    return vec2(max(span.x, min(crossing.x,crossing.y) - distanceGuard),
      min(span.y, max(crossing.x,crossing.y) + distanceGuard));
  }

  // Binary search the monotone grid only when an interval was clipped.
  // 96 nodes need at most seven comparisons. Retain one neighbouring
  // cell on each side as an extra guard against floating-point error.
  int lowerSampleNode(float observerHeight, vec2 span, GalaxyRaySampling sampling,
    int count, float inverseCount, float distance) {
    int low = 0, high = count;
    for (int j = 0; j < 7; j++) {
      if (high - low <= 1) break;
      int middle = (low + high) / 2;
      float node = sampleDistance(observerHeight, span, sampling, float(middle) * inverseCount);
      if (node <= distance) low = middle;
      else high = middle;
    }
    return low;
  }

  ivec2 contributingCells(float observerHeight, vec2 span, GalaxyRaySampling sampling,
    int count, float inverseCount, vec2 supportSpan) {
    if (supportSpan.y < supportSpan.x) return ivec2(0);
    int first = 0, last = count;
    if (supportSpan.x > span.x) first = max(0,
      lowerSampleNode(observerHeight, span, sampling, count, inverseCount, supportSpan.x) - 1);
    if (supportSpan.y < span.y) last = min(count,
      lowerSampleNode(observerHeight, span, sampling, count, inverseCount, supportSpan.y) + 2);
    return ivec2(first, last);
  }

  // Integrating beyond a consumer's representable column is unnecessary:
  // each cell has nonnegative extinction. Keep one shared integration model.
  const float referenceColumnRange = 3.0;
  const float observerColumnRange = 16.0;

  float dustColumnToStar(vec3 observer, vec3 ray, float distance, float columnLimit) {
    const int steps = 32;
    vec2 span = galaxyInterval(observer, ray, distance);
    float dust = 0.0;
    float limit = columnLimit / inverseReferenceLength;
    if (span.y > span.x && !missesRadialSupport(observer, ray, span, 69000.0)
      && !missesDustHeight(observer, ray, span)) {
      GalaxyRaySampling sampling = galaxyRaySampling(observer, ray, span);
      const float inverseCount = 1.0 / float(steps);
      vec2 supportSpan = radialContributingInterval(observer, ray, span, 69000.0);
      ivec2 radialCells = contributingCells(observer.y, span, sampling, steps, inverseCount, supportSpan);
      ivec2 heightCells = contributingCells(observer.y, span, sampling, steps, inverseCount, dustHeightInterval(observer, ray, span));
      ivec2 cells = ivec2(max(radialCells.x,heightCells.x), min(radialCells.y,heightCells.y));
      GalaxyRayFilter rayFilter = galaxyRayFilter(ray);
      float halfSlope = 0.5 * abs(ray.y);
      float start = sampleDistance(observer.y, span, sampling, float(cells.x) * inverseCount);
      for (int j = 0; j < steps; j++) {
        int i = cells.x + j;
        if (i >= cells.y) break;
        float end = sampleDistance(observer.y, span, sampling, float(i + 1) * inverseCount);
        float segment = end - start;
        float midpoint = 0.5 * (start + end);
        start = end;
        if (segment <= 0.0) continue;
        vec3 point = observer + ray * midpoint;
        dust += galaxyDensity(point, halfSlope * segment, rayFilter, 0.0, true).dust * segment;
        if (dust >= limit) return columnLimit;
      }
    }
    return dust * inverseReferenceLength;
  }

  vec3 attenuationToStar(vec3 observer, vec3 ray, float distance) {
    return exp(-dustExtinction * dustColumnToStar(observer, ray, distance, 1.0e20));
  }

  // The reference correction clamps every channel to 0.04. A normalized
  // column of 3 already exceeds that extinction in the least absorbed band.
  vec2 encodeReferenceColumn(float column) {
    float code = floor(clamp(column / referenceColumnRange, 0.0, 1.0) * 65535.0 + 0.5);
    return vec2(floor(code / 256.0), mod(code, 256.0)) / 255.0;
  }

  vec3 decodeReferenceTransmission(vec2 encoded) {
    float column = dot(encoded, vec2(65280.0, 255.0)) * (referenceColumnRange / 65535.0);
    return exp(-dustExtinction * column);
  }

  // A single optical column determines all three extinction channels.
  // Store 24 bits in a core RGBA8 target instead of three float channels.
  // At the saturation limit the largest transmission is below 8.5e-11.
  vec3 encodeObserverColumn(float column) {
    float code = min(16777215.0, floor(clamp(column / observerColumnRange, 0.0, 1.0)
      * 16777215.0 + 0.5));
    float hi = floor(code / 65536.0);
    float remainder = code - hi * 65536.0;
    float mid = floor(remainder / 256.0);
    return vec3(hi, mid, remainder - mid * 256.0) / 255.0;
  }

  vec3 decodeObserverTransmission(vec3 encoded) {
    vec3 bytes = floor(encoded * 255.0 + 0.5);
    float code = dot(bytes, vec3(65536.0, 256.0, 1.0));
    if (code >= 16777215.0) return vec3(0.0);
    return exp(-dustExtinction * (code * (observerColumnRange / 16777215.0)));
  }

  vec3 galaxyRadiance(vec3 observer, vec3 ray, float pixelAngle, int sampleCount) {
    // High quality retains the 96-cell grid. In performance passes,
    // the analytic vertical cell average needs fewer samples when the
    // planar path is short. Use a continuous effective count: at integer
    // crossings the final cell shrinks to zero, instead of redistributing
    // every node abruptly. The density filter remains independent of count.
    const int steps = 96;
    vec2 span = galaxyInterval(observer, ray, 850000.0);
    vec3 light = vec3(0.0);
    vec3 transmission = vec3(1.0);
    if (span.y > span.x && !missesRadialSupport(observer, ray, span, 0.5 / inverseArmSpan)) {
      float effectiveCount = float(clamp(sampleCount, 1, steps));
      if (sampleCount == 64) {
        float totalLength = span.y - span.x;
        float planarLength = totalLength * length(ray.xz);
        effectiveCount = min(effectiveCount, 32.0 + 32.0 * max(planarLength / 30000.0, totalLength / 85000.0));
      }
      int count = int(ceil(effectiveCount));
      float inverseCount = 1.0 / effectiveCount;
      GalaxyRaySampling sampling = galaxyRaySampling(observer, ray, span);
      vec2 supportSpan = radialContributingInterval(observer, ray, span, 0.5 / inverseArmSpan);
      ivec2 cells = contributingCells(observer.y, span, sampling, count, inverseCount, supportSpan);
      GalaxyRayFilter rayFilter = galaxyRayFilter(ray);
      float halfSlope = 0.5 * abs(ray.y);
      float start = sampleDistance(observer.y, span, sampling, float(cells.x) * inverseCount);
      for (int j = 0; j < steps; j++) {
        int i = cells.x + j;
        if (i >= cells.y) break;
        float fraction = i + 1 == count ? 1.0 : float(i + 1) * inverseCount;
        float end = sampleDistance(observer.y, span, sampling, fraction);
        float stepLength = end - start;
        float midpoint = 0.5 * (start + end);
        start = end;
        if (stepLength <= 0.0) continue;
        vec3 point = observer + ray * midpoint;
        GalaxyDensity density = galaxyDensity(point, halfSlope * stepLength, rayFilter, midpoint * pixelAngle, false);
        float pathLength = stepLength * inverseReferenceLength;
        // Broad RGB approximations to old stellar continua, hot OB stars and
        // hydrogen-line emission. Dust removes blue light preferentially.
        vec3 emission = density.oldDisk * vec3(0.91, 0.76, 0.56)
          + density.bulge * vec3(1.35, 0.95, 0.53)
          + density.young * vec3(0.46, 0.79, 1.58)
          + density.ionized * vec3(1.35, 0.23, 0.54);
        // Approximate single scattering from the local diffuse radiation field.
        // A full nonlocal scattering integral would require a separate light
        // transport solution; this bounded local term is an approximation.
        if (density.dust > 0.0) {
          vec3 opticalDepth = dustExtinction * (density.dust * pathLength);
          vec3 through = exp(-opticalDepth);
          // Continuous optical-depth integral, even for extremely thin cells.
          vec3 meanThrough = vec3(
            oneMinusTransmission(opticalDepth.r, through.r),
            oneMinusTransmission(opticalDepth.g, through.g),
            oneMinusTransmission(opticalDepth.b, through.b))
            / max(opticalDepth, vec3(1e-12));
          meanThrough = mix(vec3(1.0), meanThrough, step(vec3(1e-12), opticalDepth));
          vec3 localField = vec3(0.91, 0.76, 0.56) * (0.08 * density.oldDisk + 0.04 * density.bulge)
            + vec3(0.55, 0.81, 1.25) * (0.045 * density.young);
          emission += localField * (1.0 - exp(-0.20 * density.dust)) * 0.10;
          light += transmission * meanThrough * emission * pathLength;
          transmission *= through;
        } else {
          // With exactly zero dust there is no attenuation or scattering.
          light += transmission * emission * pathLength;
        }
        if (max(transmission.r, max(transmission.g, transmission.b)) < 0.000001) break;
      }
    }
    // Empty sightlines emit no light. A decorative blue floor becomes visible
    // as a false sky glow when camera exposure increases.
    return light;
  }
`;
