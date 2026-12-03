import { terrainRelief } from './terrain';
import { liquidReflectionShader } from './liquid-reflection';
import { terrainHorizonLookup } from './terrain-horizon';
import { cloudNoiseLookup } from './cloud-noise';
import { atmosphereColumnLookup } from './atmosphere-column';
import { atmosphereDensityLookup } from './atmosphere-density';
import { opaqueDeckRadius, solarOptics } from './solar-transmission';
import { auroraShader } from './aurora-shader';
import { auroraMorphologies } from './aurora-profile';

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
  ${atmosphereDensityLookup}
  ${planetViewRay}
  const int MAX_SOLAR_LIGHTS = 2;
  uniform int solarCount;
  uniform vec3 sunDirection[MAX_SOLAR_LIGHTS];
  uniform vec3 bodySunDirection[MAX_SOLAR_LIGHTS];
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
    uniform mat3 viewToMagnetic;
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

  float solarTableRow(float radius) {
    #if USE_SOLAR_TRANSMISSION_TABLE == 1
      float minimum = minimumLookupRadius();
      float t = sqrt(clamp((radius - minimum) / (atmosphereRadius - minimum), 0.0, 1.0));
      return (0.5 + t * (solarTableSize.y - 1.0)) / solarTableSize.y;
    #else
      return 0.0;
    #endif
  }

  vec3 sunTransmission(float r2, float inverseRadius, float alongSun, float row) {
    #if USE_SOLAR_TRANSMISSION_TABLE == 0
      return integrateSolarTransmission(r2, alongSun);
    #else
      if (blockedByDeck(r2, alongSun)) return vec3(0.0);
      float mu = clamp(alongSun * inverseRadius, -1.0, 1.0);
      float x = 0.5 + 0.5 * sign(mu) * sqrt(abs(mu));
      return textureLod(solarTransmissionTable, vec2((0.5 + x * (solarTableSize.x - 1.0)) / solarTableSize.x, row), 0.0).rgb;
    #endif
  }

  struct AtmosphereSample {
    vec3 light;
    vec3 transmission;
  };

  #if ATMOSPHERE_LAYERS > 0

    ${cloudNoiseLookup}

    vec3 rotatedCloudParcel(vec3 direction) {
      direction.xz = mat2(cloudRotation.x, cloudRotation.y, -cloudRotation.y, cloudRotation.x) * direction.xz;
      return direction;
    }

    vec2 cloudWeather(vec2 baseUv, vec3 rotatedParcel, int layer, float sampleHeight) {
      vec2 uv = baseUv;
      uv.x += 0.5 / weatherGrid.x;
      uv.y = (weatherRows[layer] + 0.5 + uv.y * (weatherGrid.y - 1.0)) / weatherGrid.z;
      // The atlas has no mipmaps and is sampled inside divergent ray loops.
      vec2 weather = textureLod(weatherMap, uv, 0.0).rg;
      // The detail perturbation of weather.g is bounded by +/- 0.11.
      // If even its highest possible cloud top is below this sample, the
      // original vertical profile is exactly zero. Avoid all noise reads.
      float maximumTop = mix(0.35, 1.0, min(1.0, weather.g + (cloudDetail ? 0.11 : 0.0)));
      if (sampleHeight >= maximumTop) return vec2(0.0);
      if (cloudDetail && weather.r > 0.0) {
        vec3 parcel = rotatedParcel + float(layer) * 2.74;
        float eddy = cloudNoise(parcel * 81.0);
        float wisps = cloudNoise(parcel * 227.0 + 1.8 * eddy);
        float detail = 0.68 * eddy + 0.32 * wisps - 0.5;
        weather.r = clamp(weather.r + detail * 1.6 * weather.r * (1.0 - weather.r), 0.0, 1.0);
        weather.g = clamp(weather.g + 0.22 * detail, 0.0, 1.0);
      }
      return weather;
    }

    ${auroraShader}

    float cloudColumn(vec3 ground, int source) {
      if (!weatherReady) return 0.0;
      float column = 0.0;
      vec3 directionToSun = sunDirection[source];
      float towardSun = dot(ground, directionToSun);
      float groundSquared = dot(ground, ground);
      float impactSquared = groundSquared - towardSun * towardSun;
      vec3 bodyGround = viewToBody * ground;
      vec3 bodySun = bodySunDirection[source];
      for (int layer = 0; layer < ATMOSPHERE_LAYERS; layer++) {
        vec4 parameters = layerParameters[layer];
        if (parameters.y >= 0.0) continue;
        float radius = parameters.x + parameters.w * 0.45;
        float depth = -towardSun + sqrt(max(0.0, radius * radius - impactSquared));
        vec3 normal = normalize(bodyGround + depth * bodySun);
        vec3 parcel = cloudDetail ? rotatedCloudParcel(normal) : normal;
        float coverage = cloudWeather(terrainUv(normal), parcel, layer, -1.0).r;
        column += -log(max(0.025, 1.0 - coverage * parameters.z)) / max(0.2, dot(normal, bodySun));
      }
      return column;
    }
  #endif

  struct ScatteringPhase {
    vec3 rayleigh[MAX_SOLAR_LIGHTS];
    vec3 mie[MAX_SOLAR_LIGHTS];
    vec2 sunBase;
    vec2 sunSlope;
    vec3 bodyClosest;
    vec3 bodySlope;
    vec3 columnRay;
    #if ATMOSPHERE_LAYERS > 0
      vec3 magneticClosest;
      vec3 magneticSlope;
    #endif
  };

  ScatteringPhase scatteringPhase(ViewRay ray) {
    // Photon travel is opposite to the direction toward the light. Phase factors
    // include pi because radiance here is relative to a white Lambertian surface.
    vec3 g2 = aerosolAsymmetry * aerosolAsymmetry;
    ScatteringPhase phase;
    phase.sunBase = vec2(0.0);
    phase.sunSlope = vec2(0.0);
    // These bases are shared by every atmospheric shell interval of this ray.
    phase.bodyClosest = viewToBody * ray.closestPoint;
    phase.bodySlope = viewToBody * ray.towardCamera;
    phase.columnRay = viewColumnReady ? viewColumnRay(ray.radialSquared) : vec3(0.0);
    #if ATMOSPHERE_LAYERS > 0
      phase.magneticClosest = viewToMagnetic * ray.closestPoint;
      phase.magneticSlope = viewToMagnetic * ray.towardCamera;
    #endif
    for (int source = 0; source < solarCount; source++) {
      phase.sunBase[source] = dot(ray.closestPoint, sunDirection[source]);
      phase.sunSlope[source] = dot(ray.towardCamera, sunDirection[source]);
      float cosine = -phase.sunSlope[source];
      phase.rayleigh[source] = 0.1875 * (1.0 + cosine * cosine) * molecularCoefficient;
      vec3 denominator = 1.0 + g2 - 2.0 * aerosolAsymmetry * cosine;
      phase.mie[source] = 0.25 * (1.0 - g2) * aerosolScattering
        / (denominator * sqrt(denominator));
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
    float startRadius = sqrt(ray.radialSquared + start * start);
    vec3 columnRay = phase.columnRay;
    vec4 previous = viewColumnAt(columnRay, start);
    for (int index = 0; index < 3; index++) {
      float fraction = float(index + 1) / 3.0;
      float t = nearSide ? 1.0 - fraction : fraction;
      float end = index == 2 ? back : (nearSide ? 1.0 : -1.0) * mix(low, high, t * t);
      vec4 next = viewColumnAt(columnRay, end);
      vec4 column = max(vec4(0.0), nearSide ? next - previous : previous - next);
      previous = next;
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
      float r2 = ray.radialSquared + z * z;
      float r = sqrt(r2);
      float visibilityRadius = max(1.0, r);
      float dip = sqrt(1.0 - 1.0 / max(1.0, r2));
      float solarRow = solarTableRow(r);
      float inverseRadius = 1.0 / max(1e-8, r);
      for (int source = 0; source < solarCount; source++) {
        float alongSun = phase.sunBase[source] + z * phase.sunSlope[source];
        float visible = sunVisibility(alongSun, visibilityRadius, dip, source);
        if (visible <= 0.0) continue;
        vec3 direct = sunTransmission(r2, inverseRadius, alongSun, solarRow) * visible * sunlight[source];
        result.light += weight * direct
          * (phase.rayleigh[source] * column.x + phase.mie[source] * column.y);
      }
      result.light += weight * emission * column.w;
      result.transmission *= through;
      start = end;
      startRadius = endRadius;
      if (all(lessThan(result.transmission, vec3(1e-8)))) {
        result.transmission = vec3(0.0);
        break;
      }
    }
  }

  bool canTraceClear(ViewRay ray, ScatteringPhase phase, float front, float back, float steps) {
    if (!viewColumnReady || gasGiant) return false;
    if (ray.radialSquared < 1.0 && (back < 0.0 || back * back + ray.radialSquared < .9999)) return false;
    // A complete grazing ray needs two half-rays. Short intervals already
    // cost less with the original midpoint integrator.
    bool crossesTangent = front > 0.0 && back < 0.0;
    if (steps < (crossesTangent ? 8.0 : 5.0)) return false;
    // Near the day/night boundary a coarse illumination sample may miss
    // the narrow penumbra. Keep the original integrator for that interval.
    float middle = 0.5 * (front + back);
    float frontDip = sqrt(max(0.0, ray.radialSquared + front * front - 1.0));
    float backDip = sqrt(max(0.0, ray.radialSquared + back * back - 1.0));
    float middleDip = sqrt(max(0.0, ray.radialSquared + middle * middle - 1.0));
    vec2 solarFront = phase.sunBase + front * phase.sunSlope;
    vec2 solarBack = phase.sunBase + back * phase.sunSlope;
    vec2 solarMiddle = phase.sunBase + middle * phase.sunSlope;
    for (int source = 0; source < solarCount; source++) {
      float ea = solarFront[source] + frontDip;
      float eb = solarBack[source] + backDip;
      float em = solarMiddle[source] + middleDip;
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
      bool activeCloud = false;
      bool activeAurora = false;
      vec3 magneticClosest = phase.magneticClosest;
      vec3 magneticSlope = phase.magneticSlope;
      bool activeLayers[ATMOSPHERE_LAYERS];
      for (int layer = 0; layer < ATMOSPHERE_LAYERS; layer++) activeLayers[layer] = false;
      if (weatherReady) {
        float midRadius = length(ray.closestPoint + 0.5 * (front + back) * ray.towardCamera);
        vec2 magneticBack = (magneticClosest + back * magneticSlope).xz;
        vec2 magneticSpan = magneticSlope.xz * (front - back);
        float maxRadius = sqrt(ray.radialSquared + max(front * front, back * back));
        float minimumFootprint = auroraMinimumFootprint(magneticBack, magneticSpan, maxRadius);
        for (int layer = 0; layer < ATMOSPHERE_LAYERS; layer++) {
          vec4 parameters = layerParameters[layer];
          if (midRadius <= parameters.x || midRadius >= parameters.x + parameters.w) continue;
          bool cloud = parameters.y < 0.0;
          if (cloud || mayCrossAurora(minimumFootprint, parameters, hydrogenAuroras[layer])) {
            activeLayers[layer] = true;
            inLayer = true;
            activeCloud = activeCloud || cloud;
            activeAurora = activeAurora || !cloud;
            float samples = 5.0;
            if (!cloud) {
              // Integrated Gaussian bands do not need a midpoint sample
              // at every narrow emission peak. Retain longitude resolution
              // for winding curtains, with extra samples on grazing rays.
              samples = max(clamp(ceil(6.0 * (front - back) / parameters.w), 6.0, 24.0),
                auroraLongitudeSamples(magneticBack + magneticSpan, magneticBack));
            }
            viewSteps = max(samples * mix(1.0, raySampleScale, cloud ? 0.8 : 0.25), viewSteps);
          }
        }
      }
    #endif
    viewSteps = max(1.0, ceil(viewSteps * sampleQuality));
    #if ATMOSPHERE_LAYERS > 0
      if (!inLayer && canTraceClear(ray, phase, front, back, viewSteps)) {
    #else
      if (canTraceClear(ray, phase, front, back, viewSteps)) {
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
    // Body coordinates are affine along the ray. Reuse the two transformed
    // vectors for all volume samples rather than multiplying a matrix per step.
    vec3 bodyClosest = phase.bodyClosest;
    vec3 bodySlope = phase.bodySlope;
    #if ATMOSPHERE_LAYERS > 0
      vec3 magneticStep = magneticSlope * stepSize;
    #endif

    bool hasAirglow = any(greaterThan(emission, vec3(0.0)));
    vec3 stepEmission = emission * stepSize;
    // Reuse the existing texture alpha on terrestrial worlds. Narrow custom
    // emission peaks retain their analytic Gaussian to avoid undersampling.
    bool lookupAirglow = !gasGiant && emissionLayer.y >= 32.0 *
      max(atmosphereRadius - 1.0, 1.0 - densityLowerRadius) / (densityWidth - 1.0);

    for (int index = 0; index < int(viewSteps); index++) {
      float z = front - (float(index) + 0.5) * stepSize;
      float radiusSquared = ray.radialSquared + z * z;
      float radius = sqrt(radiusSquared);
      vec4 density = sampleAtmosphereDensity(radius);
      vec3 segment = density.rgb * stepSize;
      vec3 gasExtinction = extinction(segment);
      float deckDepth = gasGiant ? density.a * (stepSize / cloudDeckScaleHeight) : 0.0;
      float cloudDepth = 0.0;
      vec3 cloudLight[MAX_SOLAR_LIGHTS];
      for (int source = 0; source < MAX_SOLAR_LIGHTS; source++) cloudLight[source] = vec3(0.0);
      vec3 auroraLight = vec3(0.0);
      vec2 solarAlong = phase.sunBase + z * phase.sunSlope;
      float inverseRadius = 1.0 / max(1e-8, radius);
      #if ATMOSPHERE_LAYERS > 0
        if (inLayer) {
          vec3 direction = activeCloud ? normalize(bodyClosest + z * bodySlope) : vec3(0.0);
          vec2 cloudBaseUv = activeCloud ? terrainUv(direction) : vec2(0.0);
          vec3 cloudParcel = activeCloud && cloudDetail ? rotatedCloudParcel(direction) : direction;
          vec3 magneticDirection = activeAurora ? normalize(magneticClosest + z * magneticSlope) : vec3(0.0);
          vec2 normalSun = solarAlong * inverseRadius;
          float elevation = solarCount > 0 ? max(-1.0, normalSun.x) : -1.0;
          if (solarCount > 1) elevation = max(elevation, normalSun.y);
          for (int layer = 0; layer < ATMOSPHERE_LAYERS; layer++) {
            if (!activeLayers[layer]) continue;
            vec4 parameters = layerParameters[layer];
            if (radius <= parameters.x || radius >= parameters.x + parameters.w) continue;
            if (parameters.y >= 0.0) {
              float night = 1.0 - smoothstep(-.25, .3, elevation);
              float visibility = hydrogenAuroras[layer] ? 1.0 : mix(${auroraMorphologies.terrestrial.nightFloor.toFixed(2)}, 1.0, night);
              auroraLight += auroraEmission(magneticDirection, radius, magneticStep, layer) * (stepSize * visibility);
              continue;
            }
            float height = (radius - parameters.x) / parameters.w;
            vec2 weather = cloudWeather(cloudBaseUv, cloudParcel, layer, height);
            if (weather.r <= 0.0) continue;
            // Denser columns rise higher, while the cloud base remains above the ground.
            float top = mix(0.35, 1.0, weather.g);
            float profile = smoothstep(0.0, 0.22, height) * (1.0 - smoothstep(top - 0.24, top, height));
            if (profile <= 0.0) continue;
            float opticalDepth = -log(max(0.025, 1.0 - weather.r * parameters.z));
            float opticalStep = opticalDepth * profile * stepSize / (parameters.w * (top - 0.23));
            cloudDepth += opticalStep;
            for (int source = 0; source < solarCount; source++) {
              float light = max(0.0, normalSun[source]);
              float direct = light > 0.0 ? light * exp(-opticalDepth * (top - height) / max(0.24, light)) : 0.0;
              cloudLight[source] += layerColors[layer] * opticalStep * (0.025 + direct);
            }
          }
        }
      #endif
      // Separate gas and deck attenuation once, then reuse the factors for
      // deck radiance, cloud radiance and the final ray transmittance.
      vec3 gasHalfTransmission = exp(-gasExtinction * 0.5);
      float deckHalfTransmission = gasGiant ? exp(-0.5 * deckDepth) : 1.0;
      vec3 clearHalfTransmission = gasHalfTransmission * deckHalfTransmission;
      float cloudHalfTransmission = cloudDepth > 0.0 ? exp(-0.5 * cloudDepth) : 1.0;
      vec3 halfTransmission = clearHalfTransmission * cloudHalfTransmission;
      vec3 transmission = result.transmission * halfTransmission;
      result.light += transmission * auroraLight;
      bool illuminated = false;
      vec3 deckIllumination = vec3(0.0);
      vec3 cloudIllumination = vec3(0.0);
      float visibilityRadius = max(1.0, radius);
      float horizonDip = gasGiant ? 0.0 : sqrt(1.0 - 1.0 / max(1.0, radiusSquared));
      float solarRow = solarTableRow(radius);
      for (int source = 0; source < solarCount; source++) {
        float alongSun = solarAlong[source];
        float visibleSun = sunVisibility(alongSun, visibilityRadius, horizonDip, source);
        if (visibleSun <= 0.0) continue;
        illuminated = true;
        vec3 direct = sunTransmission(radiusSquared, inverseRadius, alongSun, solarRow) * visibleSun * sunlight[source];
        result.light += transmission * direct * (phase.rayleigh[source] * segment.x + phase.mie[source] * segment.y);
        deckIllumination += direct;
        cloudIllumination += cloudLight[source] * direct;
      }
      if (illuminated && deckDepth > 0.0002) {
        vec2 uv = cloudUv(normalize(bodyClosest + z * bodySlope), atmosphereMotion.x, atmosphereMotion.y);
        vec3 color = sRGBTransferEOTF(textureLod(terrain, uv, 0.0)).rgb;
        float coverage = 1.0 - deckHalfTransmission * deckHalfTransmission;
        result.light += result.transmission * gasHalfTransmission * coverage * color * (0.012 + deckIllumination);
      }
      if (cloudDepth > 0.0001) {
        float cloudCoverage = 1.0 - cloudHalfTransmission * cloudHalfTransmission;
        result.light += result.transmission * clearHalfTransmission
          * (0.006 * cloudLight[0] + cloudIllumination) * cloudCoverage / cloudDepth;
      }
      if (hasAirglow) {
        float airglow = density.a;
        if (!lookupAirglow || radius < densityLowerRadius || radius > atmosphereRadius) {
          float airglowHeight = (radius - 1.0 - emissionLayer.x) / emissionLayer.y;
          airglow = exp(-airglowHeight * airglowHeight);
        }
        result.light += transmission * airglow * stepEmission;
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
  uniform samplerCube liquidMask;
  uniform bool hasLiquid;
  uniform vec2 liquidOptics;
  ${liquidReflectionShader}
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
    vec3 light = bodySunDirection[source];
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
      float sampleRadius = length(samplePoint);
      float rayHeight = sampleRadius - 1.0;
      if (rayHeight > terrainHeightScale) break;
      float blocker = textureGrad(surfaceTerrain, surfaceTextureDirection(samplePoint / max(1e-8, sampleRadius)), dx, dy).a * terrainHeightScale;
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
    vec2 liquidMaterial = hasLiquid ? textureGrad(liquidMask, textureDirection, dx, dy).rg : vec2(0.0);
    float liquid = liquidMaterial.r;
    float waterRoughness = liquidOptics.y;
    vec3 waterEast = vec3(0.0);
    if (liquid > 0.0) {
      waterRoughness *= liquidRoughness(liquidMaterial);
      waterEast = cross(transpose(viewToBody) * vec3(0.0, 1.0, 0.0), radialNormal);
    }
    vec3 reflected = vec3(0.0);
    float visibilityRadiusSquared = max(1.0, dot(radialNormal, radialNormal));
    float visibilityRadius = sqrt(visibilityRadiusSquared);
    float horizonDip = sqrt(1.0 - 1.0 / visibilityRadiusSquared);
    float radiusSquared = dot(point, point);
    float radius = sqrt(radiusSquared);
    float inverseRadius = 1.0 / max(1e-8, radius);
    float solarRow = solarTableRow(radius);
    // Reflect the local sky as well as the stellar disk. A single outgoing
    // transmittance lookup supplies the optical column along the reflected
    // direction. A homogeneous-source approximation avoids a second
    // atmospheric ray march; the normal view atmosphere is still traced below.
    vec3 skyDirection = vec3(0.0);
    vec3 skyLoss = vec3(0.0);
    vec3 molecularWeight = vec3(0.0);
    vec3 aerosolWeight = vec3(0.0);
    float skyFresnel = 0.0;
    if (liquid > .001 && atmosphereRadius > 1.0) {
      float nv = max(0.0, dot(radialNormal, ray.towardCamera));
      skyFresnel = liquid * liquidFresnel(nv, liquidOptics.x);
      skyDirection = reflect(-ray.towardCamera, radialNormal);
      #if USE_SOLAR_TRANSMISSION_TABLE == 1
        skyLoss = vec3(1.0) - sunTransmission(radiusSquared, inverseRadius, max(0.0, dot(point, skyDirection)), solarRow);
      #else
        // No extra ray march when the precomputed transmission is unavailable.
        vec3 depth = extinction(scaleHeights);
        skyLoss = vec3(1.0) - exp(-depth / max(.12, nv));
      #endif
      vec3 totalDepth = max(extinction(scaleHeights), vec3(1e-6));
      molecularWeight = molecularCoefficient * scaleHeights.x / totalDepth;
      aerosolWeight = aerosolScattering * scaleHeights.y / totalDepth;
    }
    for (int source = 0; source < solarCount; source++) {
      float direct = max(0.0, dot(normal, sunDirection[source]));
      float visibility = sunVisibility(dot(radialNormal, sunDirection[source]), visibilityRadius, horizonDip, source);
      float liquidDirect = liquid > 0.0 ? max(0.0, dot(radialNormal, sunDirection[source])) : 0.0;
      if (max(direct, liquidDirect) <= 0.0 || visibility <= 0.0) continue;
      vec3 transmitted = atmosphereRadius > 1.0
        ? sunTransmission(radiusSquared, inverseRadius, dot(point, sunDirection[source]), solarRow) : vec3(1.0);
      if (skyFresnel > 0.0) {
        float cosine = clamp(dot(skyDirection, sunDirection[source]), -1.0, 1.0);
        float molecularPhase = .1875 * (1.0 + cosine * cosine);
        // Use a softened HG phase for the unresolved sky reflected by
        // surface waves. The direct disk has its own narrow BRDF above.
        vec3 g = .65 * aerosolAsymmetry;
        vec3 g2 = g * g;
        vec3 denominator = max(vec3(.01), 1.0 + g2 - 2.0 * g * cosine);
        vec3 aerosolPhase = .25 * (1.0 - g2) / (denominator * sqrt(denominator));
        vec3 skyRadiance = skyLoss * (molecularWeight * molecularPhase + aerosolWeight * aerosolPhase);
        // A midpoint illumination approximation: sunlight has traversed
        // roughly half the surface optical column before scattering.
        reflected += skyFresnel * visibility * sunlight[source] * sqrt(max(vec3(0.0), transmitted)) * skyRadiance;
      }
      visibility *= terrainSunVisibility(direction, texel.a, dx, dy, source);
      // The reflected sky was accumulated above; a fully blocked direct ray
      // contributes no surface or liquid light regardless of its cloud column.
      if (visibility <= 0.0) continue;
      #if ATMOSPHERE_LAYERS > 0
        transmitted *= exp(-cloudColumn(point, source));
      #endif
      vec3 incident = visibility * sunlight[source] * transmitted;
      if (liquid > 0.0 && liquidDirect > 0.0) {
        vec2 reflection = liquidReflection(radialNormal, ray.towardCamera, sunDirection[source], waterEast,
          liquidOptics.x, waterRoughness, solarAngularRadius[source]);
        reflected += liquid * reflection.x * incident;
        direct = mix(direct, liquidDirect * reflection.y, liquid);
      } else {
        direct *= 1.0 - liquid;
      }
      illumination += direct * incident;
    }
    vec3 surface = albedo * illumination + reflected;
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
