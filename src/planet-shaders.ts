import { terrainRelief } from './terrain';
import { terrainHorizonLookup } from './terrain-horizon';
import { cloudNoiseLookup } from './cloud-noise';
import { atmosphereColumnLookup } from './atmosphere-column';
import { opaqueDeckRadius, solarOptics } from './solar-transmission';
import { auroraCurtainCount, auroraWidth } from './atmosphere-simulation';
import { auroraBandOffsets, auroraBandScales, auroraBandStrengths, auroraBands, auroraLatitudeRange, nitrogenColor } from './aurora-profile';

export const vertexShader = /* glsl */ `
  varying vec3 viewPoint;
  varying vec3 localPoint;

  void main() {
    localPoint = position;
    vec4 vertexInView = modelViewMatrix * vec4(position, 1.0);
    viewPoint = vertexInView.xyz;
    gl_Position = projectionMatrix * vertexInView;
  }
`;

const planetViewRay = /* glsl */ `
  varying vec3 viewPoint;
  uniform vec3 centerInView;
  uniform float bodyRadius;
  uniform bool perspective;

  struct ViewRay {
    vec3 towardCamera;
    vec3 closestPoint;
    float radialSquared;
  };

  ViewRay viewRay() {
    vec3 towardCamera = perspective ? normalize(-viewPoint) : vec3(0.0, 0.0, 1.0);
    vec3 point = (viewPoint - centerInView) / bodyRadius;
    vec3 closestPoint = point - dot(point, towardCamera) * towardCamera;
    return ViewRay(towardCamera, closestPoint, dot(closestPoint, closestPoint));
  }
`;

const optics = /* glsl */ `
  ${solarOptics}
  ${planetViewRay}
  const int MAX_SOLAR_LIGHTS = 2;
  uniform int solarCount;
  uniform vec3 sunDirection[MAX_SOLAR_LIGHTS];
  uniform vec3 sunlight[MAX_SOLAR_LIGHTS];
  uniform float solarAngularRadius[MAX_SOLAR_LIGHTS];
  uniform float exposure;
  uniform float radianceScale;
  uniform vec3 aerosolScattering;
  uniform vec3 aerosolAsymmetry;
  uniform vec3 emission;
  uniform vec2 emissionLayer;
  ${atmosphereColumnLookup}
  uniform sampler2D terrain;
  uniform sampler2D solarTransmissionTable;
  uniform mat3 viewToBody;
  // Longitude drift in turns and the gas deck's weather phase in radians.
  uniform vec2 atmosphereMotion;

  #if ATMOSPHERE_LAYERS > 0
    uniform sampler2D weatherMap;
    uniform bool weatherReady;
    uniform bool cloudDetail;
    uniform vec2 cloudRotation;
    // Atlas width, rows per cloud layer, and total atlas height in texels.
    uniform vec3 weatherGrid;
    uniform float weatherRows[ATMOSPHERE_LAYERS];
    uniform vec3 layerColors[ATMOSPHERE_LAYERS];
    uniform vec4 layerParameters[ATMOSPHERE_LAYERS];
    uniform mat3 bodyToMagnetic;
    uniform bool hydrogenAuroras[ATMOSPHERE_LAYERS];
    uniform vec3 upperColors[ATMOSPHERE_LAYERS];
    uniform float layerBoundaries[ATMOSPHERE_BOUNDARIES];
  #endif

  vec2 terrainUv(vec3 direction) {
    return vec2(atan(direction.x, direction.z) / 6.2831853,
      asin(clamp(-direction.y, -1.0, 1.0)) / 3.14159265 + 0.5);
  }

  vec2 cloudUv(vec3 direction, float drift, float phase) {
    vec2 uv = terrainUv(direction);
    float latitudeWarp = sin(direction.y * 12.0 + phase);
    float poleFade = 1.0 - direction.y * direction.y;
    uv.x += drift + 0.034 * latitudeWarp;
    uv.y += 0.012 * poleFade * sin(dot(direction, vec3(9.0, 4.0, 7.0)) + phase);
    return uv;
  }

  uniform float sampleQuality;

  float sunVisibility(float alongSun, float visibilityRadius, float horizonDip, int source) {
    if (gasGiant) return 1.0;
    float solarElevation = alongSun / visibilityRadius;
    return smoothstep(-solarAngularRadius[source], solarAngularRadius[source], solarElevation + horizonDip);
  }

  vec3 sunTransmission(float r2, float radius, float alongSun) {
    #if USE_SOLAR_TRANSMISSION_TABLE == 0
      return integrateSolarTransmission(r2, alongSun);
    #else
      if (blockedByDeck(r2, alongSun)) return vec3(0.0);
      float mu = clamp(alongSun / radius, -1.0, 1.0);
      float minimum = minimumLookupRadius();
      vec2 uv = vec2(0.5 + 0.5 * sign(mu) * sqrt(abs(mu)), sqrt(clamp((radius - minimum) / (atmosphereRadius - minimum), 0.0, 1.0)));
      return textureLod(solarTransmissionTable, (0.5 + uv * (solarTableSize - 1.0)) / solarTableSize, 0.0).rgb;
    #endif
  }

  struct AtmosphereSample {
    vec3 light;
    vec3 transmission;
  };

  #if ATMOSPHERE_LAYERS > 0
    const float auroraLatitudeCutoff = 16.0;

    ${cloudNoiseLookup}

    vec2 cloudWeather(vec3 direction, int layer) {
      vec2 uv = terrainUv(direction);
      uv.x += 0.5 / weatherGrid.x;
      uv.y = (weatherRows[layer] + 0.5 + uv.y * (weatherGrid.y - 1.0)) / weatherGrid.z;
      // The atlas has no mipmaps and is sampled inside divergent ray loops.
      vec2 weather = textureLod(weatherMap, uv, 0.0).rg;
      if (cloudDetail && weather.r > 0.0) {
        vec3 parcel = direction;
        parcel.xz = mat2(cloudRotation.x, cloudRotation.y, -cloudRotation.y, cloudRotation.x) * parcel.xz;
        parcel += float(layer) * 2.74;
        float eddy = cloudNoise(parcel * 81.0);
        float wisps = cloudNoise(parcel * 227.0 + 1.8 * eddy);
        float detail = 0.68 * eddy + 0.32 * wisps - 0.5;
        weather.r = clamp(weather.r + detail * 1.6 * weather.r * (1.0 - weather.r), 0.0, 1.0);
        weather.g = clamp(weather.g + 0.22 * detail, 0.0, 1.0);
      }
      return weather;
    }

    // A curtain and its height profile are locally Gaussian along a ray step.
    // Integrate their product instead of requiring a sample near every peak.
    float auroraErf(float x) {
      float t = 1.0 / (1.0 + 0.3275911 * abs(x));
      float polynomial = (((((1.061405429 * t - 1.453152027) * t + 1.421413741)
        * t - 0.284496736) * t + 0.254829592) * t);
      return sign(x) * (1.0 - polynomial * exp(-x * x));
    }

    float auroraFade(float height) {
      return smoothstep(0.0, .05, height) * (1.0 - smoothstep(.88, 1.0, height));
    }

    float auroraGaussianInterval(vec2 bounds, vec2 lateral, vec2 altitude, float peak, float width) {
      if (bounds.y <= bounds.x) return 0.0;
      vec2 offset = vec2(lateral.x, (altitude.x - peak) / width);
      vec2 slope = vec2(lateral.y, altitude.y / width);
      float curvature = dot(slope, slope);
      float center = curvature > 1e-6 ? -dot(offset, slope) / curvature : 0.5 * (bounds.x + bounds.y);
      float nearest = clamp(center, bounds.x, bounds.y);
      vec2 closest = offset + slope * nearest;
      if (dot(closest, closest) > 16.0) return 0.0;
      // The thin fades at the layer boundaries vary slowly across most of
      // the Gaussian's energy. Evaluate them at its strongest contribution.
      float fade = auroraFade(altitude.x + altitude.y * nearest);
      if (curvature < .01) {
        vec2 middle = offset + slope * (0.5 * (bounds.x + bounds.y));
        return (bounds.y - bounds.x) * exp(-dot(middle, middle)) * fade;
      }
      float root = sqrt(curvature);
      vec2 residual = offset + slope * center;
      vec2 limits = root * (bounds - center);
      float area = max(0.0, auroraErf(limits.y) - auroraErf(limits.x));
      return 0.886226925 * area * exp(-dot(residual, residual)) * fade / root;
    }

    float auroraBandColumn(vec2 lateral, vec2 altitude, vec3 profile) {
      // The widths above and below the emission peak differ. Split at that
      // peak; each half has a closed-form integral in terms of erf.
      if (abs(altitude.y) < 1e-5) {
        return auroraGaussianInterval(vec2(-.5, .5), lateral, altitude, profile.x,
          altitude.x < profile.x ? profile.y : profile.z);
      }
      float split = clamp((profile.x - altitude.x) / altitude.y, -.5, .5);
      float firstWidth = altitude.y > 0.0 ? profile.y : profile.z;
      float secondWidth = altitude.y > 0.0 ? profile.z : profile.y;
      return auroraGaussianInterval(vec2(-.5, split), lateral, altitude, profile.x, firstWidth)
        + auroraGaussianInterval(vec2(split, .5), lateral, altitude, profile.x, secondWidth);
    }

    float auroraLongitudeSamples(ViewRay ray, float front, float back) {
      mat3 viewToMagnetic = bodyToMagnetic * viewToBody;
      vec2 a = (viewToMagnetic * (ray.closestPoint + front * ray.towardCamera)).xz;
      vec2 b = (viewToMagnetic * (ray.closestPoint + back * ray.towardCamera)).xz;
      // Longitude can change rapidly near the magnetic axis. Keep more
      // samples there so the local linear curtain approximation stays valid.
      float sweep = atan(abs(a.x * b.y - a.y * b.x), dot(a, b));
      return clamp(ceil(sweep * (${auroraWidth.toFixed(1)} / 6.2831853) / 2.0), 1.0, 48.0);
    }

    bool mayCrossAurora(ViewRay ray, float front, float back, vec4 parameters) {
      mat3 viewToMagnetic = bodyToMagnetic * viewToBody;
      vec2 start = (viewToMagnetic * (ray.closestPoint + back * ray.towardCamera)).xz;
      vec2 span = (viewToMagnetic * ray.towardCamera).xz * (front - back);
      float spanSquared = dot(span, span);
      float t = spanSquared > 0.0 ? clamp(-dot(start, span) / spanSquared, 0.0, 1.0) : 0.0;
      vec2 nearest = start + span * t;
      // Bound the dipole footprint cosine using the minimum distance to the
      // magnetic axis and the maximum radius anywhere along the segment.
      float maxRadius = sqrt(ray.radialSquared + max(front * front, back * back));
      float minFootCosSquared = parameters.x * dot(nearest, nearest) / (maxRadius * maxRadius * maxRadius);
      float bandEdge = cos(radians(max(0.0, parameters.y - auroraLatitudeCutoff)));
      return minFootCosSquared <= bandEdge * bandEdge + 1e-5;
    }

    vec3 auroraEmission(vec3 direction, float radius, vec3 magneticStep, int layer) {
      vec4 parameters = layerParameters[layer];
      vec3 magnetic = bodyToMagnetic * direction;
      // Follow the dipole field line down to its footprint on the base of the curtain.
      float horizontal = max(1e-6, dot(magnetic.xz, magnetic.xz));
      float footCos = sqrt(parameters.x / radius * horizontal);
      float latitudeOffset = degrees(acos(clamp(footCos, 0.0, 1.0))) - parameters.y;
      float latitudeStep = degrees(footCos / sqrt(max(1e-6, 1.0 - footCos * footCos))) *
        (1.5 * dot(magnetic, magneticStep) - dot(magnetic.xz, magneticStep.xz) / horizontal) / radius;
      if (abs(latitudeOffset) > auroraLatitudeCutoff + 0.5 * abs(latitudeStep)) return vec3(0.0);
      float longitude = atan(magnetic.x, magnetic.z) / 6.2831853;
      float longitudeStep = (magnetic.z * magneticStep.x - magnetic.x * magneticStep.z) /
        (6.2831853 * horizontal * radius);
      float row = weatherRows[layer] + (magnetic.y < 0.0 ? 0.5 : 1.5);
      float longitudeScale = ${auroraWidth.toFixed(1)} / weatherGrid.x;
      vec2 uv = vec2(longitude * longitudeScale + 0.5 / weatherGrid.x, row / weatherGrid.z);
      float height = (radius - parameters.x) / parameters.w;
      vec2 altitude = vec2(height, dot(magnetic, magneticStep) / parameters.w);
      bool hydrogen = hydrogenAuroras[layer];
      const vec3 offsets = vec3(${auroraBandOffsets.map(offset => offset.toFixed(1)).join(', ')});
      const vec3 strengths = vec3(${auroraBandStrengths.map(strength => strength.toFixed(2)).join(', ')});
      vec3 column = vec3(0.0);
      for (int curtain = 0; curtain < ${auroraCurtainCount}; curtain++) {
        vec2 sampleUv = uv + vec2(0.0, 2.0 * float(curtain) / weatherGrid.z);
        vec4 arc = textureLod(weatherMap, sampleUv, 0.0);
        float offset = latitudeOffset - offsets[curtain] - (arc.r * 2.0 - 1.0) * ${auroraLatitudeRange.toFixed(1)};
        // Use a symmetric secant of the moving curtain, rather than a
        // one-sided derivative, over the wider integration segment.
        vec2 shift = vec2(0.5 * longitudeStep * longitudeScale, 0.0);
        float previousCenter = textureLod(weatherMap, sampleUv - shift, 0.0).r;
        float nextCenter = textureLod(weatherMap, sampleUv + shift, 0.0).r;
        float arcStep = latitudeStep - (nextCenter - previousCenter) * ${(2 * auroraLatitudeRange).toFixed(1)};
        if (abs(offset) > 3.2 + 0.5 * abs(arcStep)) continue;
        float width = (hydrogen ? .23 : .15) + .12 * arc.b;
        vec2 lateral = vec2(offset, arcStep);
        float strength = strengths[curtain] * arc.b;
        if (hydrogen) {
          column.x += strength * auroraBandColumn(lateral / width, altitude, vec3(${auroraBands.hydrogen.join(', ')}));
        } else {
          column.x += strength * auroraBandColumn(lateral / width, altitude, vec3(${auroraBands.oxygenGreen.join(', ')}));
          column.y += strengths[curtain] * arc.g * auroraBandColumn(lateral / (width * 2.8), altitude, vec3(${auroraBands.oxygenRed.join(', ')}));
          column.z += arc.a * arc.a * strength * auroraBandColumn(lateral / width, altitude, vec3(${auroraBands.nitrogen.join(', ')}));
        }
      }
      float scale = parameters.z / parameters.w;
      if (hydrogen) {
        return layerColors[layer] * (scale * ${auroraBandScales.hydrogen.toFixed(2)} * column.x);
      }
      return scale * (layerColors[layer] * (${auroraBandScales.oxygenGreen.toFixed(2)} * column.x)
        + upperColors[layer] * (${auroraBandScales.oxygenRed.toFixed(2)} * column.y)
        + vec3(${nitrogenColor.map(color => color.toFixed(2)).join(', ')}) * (${auroraBandScales.nitrogen.toFixed(2)} * column.z));
    }

    float cloudColumn(vec3 ground, vec3 directionToSun) {
      if (!weatherReady) return 0.0;
      float column = 0.0;
      float towardSun = dot(ground, directionToSun);
      for (int layer = 0; layer < ATMOSPHERE_LAYERS; layer++) {
        vec4 parameters = layerParameters[layer];
        if (parameters.y >= 0.0) continue;
        float radius = parameters.x + parameters.w * 0.45;
        float depth = -towardSun + sqrt(max(0.0, radius * radius - dot(ground, ground) + towardSun * towardSun));
        vec3 normal = normalize(ground + depth * directionToSun);
        float coverage = cloudWeather(normalize(viewToBody * normal), layer).r;
        column += -log(max(0.025, 1.0 - coverage * parameters.z)) / max(0.2, dot(normal, directionToSun));
      }
      return column;
    }
  #endif

  struct ScatteringPhase {
    vec3 rayleigh[MAX_SOLAR_LIGHTS];
    vec3 mie[MAX_SOLAR_LIGHTS];
  };

  ScatteringPhase scatteringPhase(ViewRay ray) {
    // Photon travel is opposite to the direction toward the light. Phase factors
    // include pi because radiance here is relative to a white Lambertian surface.
    vec3 g2 = aerosolAsymmetry * aerosolAsymmetry;
    ScatteringPhase phase;
    for (int source = 0; source < solarCount; source++) {
      float cosine = dot(-sunDirection[source], ray.towardCamera);
      phase.rayleigh[source] = 0.1875 * (1.0 + cosine * cosine) * molecularCoefficient;
      phase.mie[source] = 0.25 * (1.0 - g2) * aerosolScattering
        / pow(1.0 + g2 - 2.0 * aerosolAsymmetry * cosine, vec3(1.5));
    }
    return phase;
  }

  // Integrate a clear half-ray using cached columns and three illumination
  // samples. Unlike midpoint density sampling, the integrated extinction
  // and species columns remain valid even in a thick or very thin layer.
  void traceClearHalf(ViewRay ray, ScatteringPhase phase, float front, float back,
    inout AtmosphereSample result) {
    float low = min(abs(front), abs(back));
    float high = max(abs(front), abs(back));
    bool nearSide = front > 0.0;
    float start = front;
    vec4 previous = viewColumnAt(ray.radialSquared, start);
    for (int index = 0; index < 3; index++) {
      float fraction = float(index + 1) / 3.0;
      float t = nearSide ? 1.0 - fraction : fraction;
      float end = index == 2 ? back : (nearSide ? 1.0 : -1.0) * mix(low, high, t * t);
      vec4 next = viewColumnAt(ray.radialSquared, end);
      vec4 column = max(vec4(0.0), nearSide ? next - previous : previous - next);
      previous = next;
      float startRadius = sqrt(ray.radialSquared + start * start);
      float endRadius = sqrt(ray.radialSquared + end * end);
      vec3 opticalDepth = extinction(column.xyz);
      vec3 through = exp(-opticalDepth);
      // Exact mean transmittance for a constant source per optical depth.
      vec3 meanThrough = mix(1.0 - .5 * opticalDepth,
        (1.0 - through) / max(opticalDepth, vec3(1e-6)), step(vec3(.001), opticalDepth));
      vec3 weight = result.transmission * meanThrough;
      float densityBias = (startRadius - endRadius) / max(1e-6, min(scaleHeights.x, scaleHeights.y));
      float thick = max(opticalDepth.x, max(opticalDepth.y, opticalDepth.z));
      float sampleFraction = clamp(.5 + .32 * densityBias / (2.0 + abs(densityBias))
        - .3 * thick / (1.0 + thick), .12, .88);
      float z = mix(start, end, sampleFraction);
      vec3 point = ray.closestPoint + z * ray.towardCamera;
      float r2 = ray.radialSquared + z * z;
      float r = sqrt(r2);
      float visibilityRadius = max(1.0, r);
      float dip = sqrt(1.0 - 1.0 / max(1.0, r2));
      for (int source = 0; source < solarCount; source++) {
        float alongSun = dot(point, sunDirection[source]);
        float visible = sunVisibility(alongSun, visibilityRadius, dip, source);
        if (visible <= 0.0) continue;
        vec3 direct = sunTransmission(r2, r, alongSun) * visible * sunlight[source];
        result.light += weight * direct
          * (phase.rayleigh[source] * column.x + phase.mie[source] * column.y);
      }
      result.light += weight * emission * column.w;
      result.transmission *= through;
      start = end;
      if (all(lessThan(result.transmission, vec3(1e-8)))) {
        result.transmission = vec3(0.0);
        break;
      }
    }
  }

  bool canTraceClear(ViewRay ray, float front, float back, float steps) {
    if (!viewColumnReady || gasGiant) return false;
    if (ray.radialSquared < 1.0 && (back < 0.0 || back * back + ray.radialSquared < .9999)) return false;
    // A complete grazing ray needs two half-rays. Short intervals already
    // cost less with the original midpoint integrator.
    bool crossesTangent = front > 0.0 && back < 0.0;
    if (steps < (crossesTangent ? 8.0 : 5.0)) return false;
    // Near the day/night boundary a coarse illumination sample may miss
    // the narrow penumbra. Keep the original integrator for that interval.
    for (int source = 0; source < solarCount; source++) {
      vec3 a = ray.closestPoint + front * ray.towardCamera;
      vec3 b = ray.closestPoint + back * ray.towardCamera;
      vec3 m = 0.5 * (a + b);
      float ea = dot(a, sunDirection[source]) + sqrt(max(0.0, dot(a, a) - 1.0));
      float eb = dot(b, sunDirection[source]) + sqrt(max(0.0, dot(b, b) - 1.0));
      float em = dot(m, sunDirection[source]) + sqrt(max(0.0, dot(m, m) - 1.0));
      float margin = 2.0 * atmosphereRadius * solarAngularRadius[source] + .02;
      if (min(ea, min(eb, em)) < margin && max(ea, max(eb, em)) > -margin) return false;
    }
    return true;
  }

  void traceGas(ViewRay ray, ScatteringPhase phase, float front, float back, float totalLength,
    float raySampleScale, inout AtmosphereSample result) {
    if (front <= back || !any(greaterThan(result.transmission, vec3(0.0)))) return;
    float viewSteps = ceil(18.0 * (front - back) / totalLength) * raySampleScale;
    #if ATMOSPHERE_LAYERS > 0
      bool inLayer = false;
      bool activeLayers[ATMOSPHERE_LAYERS];
      for (int layer = 0; layer < ATMOSPHERE_LAYERS; layer++) activeLayers[layer] = false;
      if (weatherReady) {
        float midRadius = length(ray.closestPoint + 0.5 * (front + back) * ray.towardCamera);
        for (int layer = 0; layer < ATMOSPHERE_LAYERS; layer++) {
          vec4 parameters = layerParameters[layer];
          if (midRadius <= parameters.x || midRadius >= parameters.x + parameters.w) continue;
          bool cloud = parameters.y < 0.0;
          if (cloud || mayCrossAurora(ray, front, back, parameters)) {
            activeLayers[layer] = true;
            inLayer = true;
            float samples = 5.0;
            if (!cloud) {
              // Integrated Gaussian bands do not need a midpoint sample
              // at every narrow emission peak. Retain longitude resolution
              // for winding curtains, with extra samples on grazing rays.
              samples = max(clamp(ceil(6.0 * (front - back) / parameters.w), 6.0, 24.0),
                auroraLongitudeSamples(ray, front, back));
            }
            viewSteps = max(samples * mix(1.0, raySampleScale, cloud ? 0.8 : 0.25), viewSteps);
          }
        }
      }
    #endif
    viewSteps = max(1.0, ceil(viewSteps * sampleQuality));
    #if ATMOSPHERE_LAYERS > 0
      if (!inLayer && canTraceClear(ray, front, back, viewSteps)) {
    #else
      if (canTraceClear(ray, front, back, viewSteps)) {
    #endif
      if (front > 0.0 && back < 0.0) {
        traceClearHalf(ray, phase, front, 0.0, result);
        if (any(greaterThan(result.transmission, vec3(0.0)))) traceClearHalf(ray, phase, 0.0, back, result);
      } else {
        traceClearHalf(ray, phase, front, back, result);
      }
      return;
    }
    float stepSize = (front - back) / viewSteps;
    #if ATMOSPHERE_LAYERS > 0
      vec3 magneticStep = bodyToMagnetic * viewToBody * ray.towardCamera * stepSize;
    #endif

    bool hasAirglow = any(greaterThan(emission, vec3(0.0)));

    for (int index = 0; index < int(viewSteps); index++) {
      float z = front - (float(index) + 0.5) * stepSize;
      vec3 point = ray.closestPoint + z * ray.towardCamera;
      float radiusSquared = ray.radialSquared + z * z;
      float radius = sqrt(radiusSquared);
      vec3 segment = densities(radius) * stepSize;
      vec3 gasExtinction = extinction(segment);
      float deckDepth = gasGiant ? deckDensity(radius) * stepSize : 0.0;
      float cloudDepth = 0.0;
      vec3 cloudLight[MAX_SOLAR_LIGHTS];
      for (int source = 0; source < MAX_SOLAR_LIGHTS; source++) cloudLight[source] = vec3(0.0);
      vec3 auroraLight = vec3(0.0);
      #if ATMOSPHERE_LAYERS > 0
        if (inLayer) {
          vec3 normal = point / radius;
          vec3 direction = normalize(viewToBody * normal);
          for (int layer = 0; layer < ATMOSPHERE_LAYERS; layer++) {
            if (!activeLayers[layer]) continue;
            vec4 parameters = layerParameters[layer];
            if (radius <= parameters.x || radius >= parameters.x + parameters.w) continue;
            if (parameters.y >= 0.0) {
              float elevation = -1.0;
              for (int source = 0; source < solarCount; source++) elevation = max(elevation, dot(normal, sunDirection[source]));
              float night = 1.0 - smoothstep(-.25, .3, elevation);
              float visibility = hydrogenAuroras[layer] ? 1.0 : mix(.16, 1.0, night);
              auroraLight += auroraEmission(direction, radius, magneticStep, layer) * (stepSize * visibility);
              continue;
            }
            vec2 weather = cloudWeather(direction, layer);
            if (weather.r <= 0.0) continue;
            float height = (radius - parameters.x) / parameters.w;
            // Denser columns rise higher, while the cloud base remains above the ground.
            float top = mix(0.35, 1.0, weather.g);
            float profile = smoothstep(0.0, 0.22, height) * (1.0 - smoothstep(top - 0.24, top, height));
            if (profile <= 0.0) continue;
            float opticalDepth = -log(max(0.025, 1.0 - weather.r * parameters.z));
            float opticalStep = opticalDepth * profile * stepSize / (parameters.w * (top - 0.23));
            cloudDepth += opticalStep;
            for (int source = 0; source < solarCount; source++) {
              float light = max(0.0, dot(normal, sunDirection[source]));
              float direct = light > 0.0 ? light * exp(-opticalDepth * (top - height) / max(0.24, light)) : 0.0;
              cloudLight[source] += layerColors[layer] * opticalStep * (0.025 + direct);
            }
          }
        }
      #endif
      vec3 clearHalfTransmission = exp(-(gasExtinction + deckDepth) * 0.5);
      float cloudHalfTransmission = cloudDepth > 0.0 ? exp(-0.5 * cloudDepth) : 1.0;
      vec3 halfTransmission = clearHalfTransmission * cloudHalfTransmission;
      vec3 transmission = result.transmission * halfTransmission;
      result.light += transmission * auroraLight;
      bool illuminated = false;
      vec3 deckIllumination = vec3(0.0);
      vec3 cloudIllumination = vec3(0.0);
      float visibilityRadius = max(1.0, radius);
      float horizonDip = gasGiant ? 0.0 : sqrt(1.0 - 1.0 / max(1.0, radiusSquared));
      for (int source = 0; source < solarCount; source++) {
        float alongSun = dot(point, sunDirection[source]);
        float visibleSun = sunVisibility(alongSun, visibilityRadius, horizonDip, source);
        if (visibleSun <= 0.0) continue;
        illuminated = true;
        vec3 direct = sunTransmission(radiusSquared, radius, alongSun) * visibleSun * sunlight[source];
        result.light += transmission * direct * (phase.rayleigh[source] * segment.x + phase.mie[source] * segment.y);
        deckIllumination += direct;
        cloudIllumination += cloudLight[source] * direct;
      }
      if (illuminated && deckDepth > 0.0002) {
        vec2 uv = cloudUv(normalize(viewToBody * point), atmosphereMotion.x, atmosphereMotion.y);
        vec3 color = sRGBTransferEOTF(textureLod(terrain, uv, 0.0)).rgb;
        float coverage = 1.0 - exp(-deckDepth);
        result.light += result.transmission * exp(-gasExtinction * 0.5) * coverage * color * (0.012 + deckIllumination);
      }
      if (cloudDepth > 0.0001) {
        float cloudCoverage = 1.0 - cloudHalfTransmission * cloudHalfTransmission;
        result.light += result.transmission * clearHalfTransmission
          * (0.006 * cloudLight[0] + cloudIllumination) * cloudCoverage / cloudDepth;
      }
      if (hasAirglow) {
        float airglowHeight = (radius - 1.0 - emissionLayer.x) / emissionLayer.y;
        result.light += transmission * exp(-airglowHeight * airglowHeight) * emission * stepSize;
      }
      result.transmission = transmission * halfTransmission;
      // A small residual can still show a bright HDR star through an opaque column.
      if (all(lessThan(result.transmission, vec3(1e-8)))) {
        result.transmission = vec3(0.0);
        break;
      }
    }
  }


  void traceAtmosphereSegment(ViewRay ray, ScatteringPhase phase, float front, float back, float sampleLength,
    float raySampleScale, inout AtmosphereSample result) {
    // Rays immediately outside the opaque deck still need the same near-side
    // samples as rays that hit it. Integrate their far side separately.
    if (gasGiant && front > 0.0 && back < 0.0) {
      traceGas(ray, phase, front, 0.0, sampleLength, raySampleScale, result);
      front = 0.0;
    }
    traceGas(ray, phase, front, back, sampleLength, raySampleScale, result);
  }

  AtmosphereSample traceAtmosphere(ViewRay ray, float back) {
    float front = sqrt(max(0.0, atmosphereRadius * atmosphereRadius - ray.radialSquared));
    float sampleLength = front - back;
    if (gasGiant && back < 0.0) {
      float outsideDeck = smoothstep(opaqueDeckRadius * opaqueDeckRadius, 1.04 * 1.04, ray.radialSquared);
      sampleLength = mix(front, sampleLength, outsideDeck);
    }
    sampleLength = max(0.00001, sampleLength);
    float cursor = front;
    AtmosphereSample result = AtmosphereSample(vec3(0.0), vec3(1.0));
    ScatteringPhase phase = scatteringPhase(ray);
    // Keep grazing rays dense, where extinction shapes the limb and a star may
    // shine through the atmospheric column behind the planet.
    float limbStart = gasGiant ? 0.46 : 0.60;
    float limbEnd = gasGiant ? 0.82 : 0.97;
    float raySampleScale = mix(gasGiant ? 0.56 : 0.42, 0.88, smoothstep(limbStart, limbEnd, ray.radialSquared));

    #if ATMOSPHERE_LAYERS > 0
      // Visit the near side from outside in, then the far side from inside out.
      for (int event = 0; event < ATMOSPHERE_BOUNDARIES * 2; event++) {
        bool nearSide = event < ATMOSPHERE_BOUNDARIES;
        float radius = layerBoundaries[nearSide ? event : ATMOSPHERE_BOUNDARIES * 2 - 1 - event];
        float squaredDepth = radius * radius - ray.radialSquared;
        if (squaredDepth <= 0.0) continue;
        float depth = sqrt(squaredDepth) * (nearSide ? 1.0 : -1.0);
        if (depth < back) break;
        traceAtmosphereSegment(ray, phase, cursor, depth, sampleLength, raySampleScale, result);
        cursor = depth;
      }
    #endif
    traceAtmosphereSegment(ray, phase, cursor, back, sampleLength, raySampleScale, result);
    return result;
  }

`;

export const surfaceShader = /* glsl */ `
  ${optics}
  varying vec3 localPoint;
  uniform samplerCube surfaceTerrain;
  ${terrainHorizonLookup}

  const float terrainHeightScale = ${terrainRelief.heightScale};

  vec3 surfaceNormal(vec3 point, float elevation) {
    vec3 normal = normalize(point);
    vec3 dx = dFdx(point);
    vec3 dy = dFdy(point);
    vec3 u = cross(dy, normal);
    vec3 v = cross(normal, dx);
    float determinant = dot(dx, u);
    // Evaluate derivatives before neighboring fragments can take different branches.
    float elevationDx = dFdx(elevation);
    float elevationDy = dFdy(elevation);
    if (abs(determinant) < 1e-9) return normal;
    vec3 slope = (elevationDx * u + elevationDy * v) / determinant;
    return normalize(normal - slope * terrainHeightScale);
  }

  vec3 surfaceTextureDirection(vec3 direction) {
    // Keep the terrain aligned with its original longitude and latitude axes.
    return vec3(direction.z, -direction.y, direction.x);
  }

  float terrainSunVisibility(vec3 direction, float height, vec3 dx, vec3 dy, int source) {
    vec3 light = normalize(viewToBody * sunDirection[source]);
    vec3 mapDirection = surfaceTextureDirection(direction);
    // The longitude-based tangent frame becomes unstable near the poles.
    // Keep exact tracing there and whenever the horizon map is unavailable.
    if (terrainHorizonReady && abs(mapDirection.y) < .96) {
      return horizonVisibility(mapDirection, surfaceTextureDirection(light), solarAngularRadius[source]);
    }
    vec3 origin = direction * (1.0 + height * terrainHeightScale);
    float visibility = 1.0;
    // Follow the light ray above the sphere and compare it with nearby terrain.
    for (int step = 0; step < ${terrainRelief.shadowSteps}; ++step) {
      float index = float(step);
      float distance = ${terrainRelief.shadowStart} + ${terrainRelief.shadowStepScale} * index * index;
      vec3 samplePoint = origin + light * distance;
      float rayHeight = length(samplePoint) - 1.0;
      if (rayHeight > terrainHeightScale) break;
      float blocker = textureGrad(surfaceTerrain, surfaceTextureDirection(normalize(samplePoint)), dx, dy).a * terrainHeightScale;
      float penumbra = ${terrainRelief.shadowBias} + distance * solarAngularRadius[source];
      visibility = min(visibility, smoothstep(-penumbra, penumbra, rayHeight - blocker + ${terrainRelief.shadowBias}));
      if (visibility <= 0.0) break;
    }
    return visibility;
  }

  void main() {
    ViewRay ray = viewRay();
    vec3 point = (viewPoint - centerInView) / bodyRadius;
    vec3 direction = normalize(localPoint);
    vec3 textureDirection = surfaceTextureDirection(direction);
    vec3 dx = dFdx(textureDirection);
    vec3 dy = dFdy(textureDirection);
    vec4 texel = textureGrad(surfaceTerrain, textureDirection, dx, dy);
    vec3 albedo = sRGBTransferEOTF(texel).rgb;
    vec3 normal = surfaceNormal(point, texel.a);
    vec3 illumination = vec3(0.008);
    vec3 radialNormal = normalize(point);
    float visibilityRadiusSquared = max(1.0, dot(radialNormal, radialNormal));
    float visibilityRadius = sqrt(visibilityRadiusSquared);
    float horizonDip = sqrt(1.0 - 1.0 / visibilityRadiusSquared);
    float radiusSquared = dot(point, point);
    float radius = sqrt(radiusSquared);
    for (int source = 0; source < solarCount; source++) {
      float direct = max(0.0, dot(normal, sunDirection[source]));
      float visibility = sunVisibility(dot(radialNormal, sunDirection[source]), visibilityRadius, horizonDip, source);
      if (direct <= 0.0 || visibility <= 0.0) continue;
      visibility *= terrainSunVisibility(direction, texel.a, dx, dy, source);
      vec3 transmitted = atmosphereRadius > 1.0
        ? sunTransmission(radiusSquared, radius, dot(point, sunDirection[source])) : vec3(1.0);
      #if ATMOSPHERE_LAYERS > 0
        transmitted *= exp(-cloudColumn(point, sunDirection[source]));
      #endif
      illumination += direct * visibility * sunlight[source] * transmitted;
    }
    vec3 surface = albedo * illumination;
    if (atmosphereRadius > 1.0) {
      AtmosphereSample atmosphere = traceAtmosphere(ray, dot(point, ray.towardCamera));
      surface = surface * atmosphere.transmission + atmosphere.light;
    }
    gl_FragColor = vec4(surface * exposure * radianceScale, 0.0);
  }
`;

export const gasDeckShader = /* glsl */ `
  ${planetViewRay}

  void main() {
    ViewRay ray = viewRay();
    if (ray.radialSquared >= ${opaqueDeckRadius} * ${opaqueDeckRadius}) discard;
    gl_FragColor = vec4(0.0);
  }
`;

export const atmosphereShader = /* glsl */ `
  ${optics}

  void main() {
    ViewRay ray = viewRay();
    float radial = sqrt(ray.radialSquared);
    float edge = max(fwidth(radial), 0.0001);
    if (!gasGiant && radial < 1.0 - 0.75 * edge) {
      // The surface pass already includes this atmosphere. Return without
      // tracing the shell again, and leave the HDR blend destination intact.
      gl_FragColor = vec4(0.0);
      return;
    }

    float deckIntersection = opaqueDeckRadius * opaqueDeckRadius - ray.radialSquared;
    float back = gasGiant && deckIntersection > 0.0
      ? sqrt(deckIntersection)
      : -sqrt(max(0.0, atmosphereRadius * atmosphereRadius - ray.radialSquared));
    AtmosphereSample atmosphere = traceAtmosphere(ray, back);
    vec3 color = atmosphere.light * exposure * radianceScale;
    float extinctionAlpha = 1.0 - dot(atmosphere.transmission, vec3(0.2126, 0.7152, 0.0722));
    float coverage = gasGiant ? 1.0 : smoothstep(1.0 - 0.75 * edge, 1.0, radial);
    // Add scattered light while attenuating the background only by optical extinction.
    gl_FragColor = vec4(color * coverage, extinctionAlpha * coverage);
  }
`;
