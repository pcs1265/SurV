import { terrainRelief } from './terrain';
import { liquidReflectionShader } from './liquid-reflection';
import { terrainHorizonLookup } from './terrain-horizon';
import { cloudNoiseLookup } from './cloud-noise';
import { atmosphereColumnLookup } from './atmosphere-column';
import { gasDeckGeometry, solarOptics } from './solar-transmission';
import { auroraShader } from './aurora-shader';
import { referenceSkyIrradiance } from './radiance-policy';
import { auroraMorphologies } from './aurora-profile';
import type { AtmosphereLayer } from './space-scene';

// Classify physical media, not named planets or device tiers. The same
// definitions are used by live materials and catalogue warm-up.
export function atmosphereMediaDefines(layers: readonly AtmosphereLayer[]) {
  const auroras = layers.filter(layer => layer.kind === 'aurora');
  const hydrogen = auroras.filter(layer => layer.spectrum === 'hydrogen').length;
  return {
    ATMOSPHERE_CLOUDS: Number(layers.some(layer => layer.kind === 'cloud')),
    ATMOSPHERE_AURORAS: Number(auroras.length > 0),
    ATMOSPHERE_HYDROGEN: hydrogen === 0 ? 0 : hydrogen === auroras.length ? 1 : 2,
  };
}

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

// Camera-facing conservative rectangle. Its perspective bound includes
// the nearest possible sphere depth and off-axis displacement. The fragment
// shader uses the same physical ray/optics as the tessellated sphere.
export const planetProxyVertexShader = /* glsl */ `
  varying vec3 viewPoint;
  varying vec3 localPoint;
  #ifdef PLANET_DECK_BATCH
    attribute vec4 deckCenterRadius;
    attribute float deckScaleHeight;
    flat varying vec3 centerInView;
    flat varying float bodyRadius;
    flat varying vec3 scaleHeights;
  #else
    uniform vec3 centerInView;
  #endif
  uniform bool perspective;
  uniform vec2 planetViewportSize;
  void main() {
    #ifdef PLANET_DECK_BATCH
      centerInView = deckCenterRadius.xyz;
      bodyRadius = deckCenterRadius.w;
      scaleHeights = vec3(deckScaleHeight, 1.0, 1.0);
      float radius = bodyRadius;
    #else
      float radius = length(modelViewMatrix[0].xyz);
    #endif
    float depth = -centerInView.z;
    vec2 extent = vec2(radius);
    if (perspective) extent *= (depth + abs(centerInView.xy)) / max(1e-8, depth - radius);
    // A one-pixel conservative guard covers rasterizer subpixel snapping.
    extent += (perspective ? depth : 1.0) * 2.0 /
      (abs(vec2(projectionMatrix[0][0], projectionMatrix[1][1])) * planetViewportSize);
    localPoint = position;
    viewPoint = centerInView + vec3(position.xy * extent, 0.0);
    gl_Position = projectionMatrix * vec4(viewPoint, 1.0);
  }
`;

export const planetViewRay = /* glsl */ `
  varying vec3 viewPoint;
  #ifdef PLANET_DECK_BATCH
    flat varying vec3 centerInView;
    flat varying float bodyRadius;
  #else
    uniform vec3 centerInView;
    uniform float bodyRadius;
  #endif
  uniform bool perspective;
  #ifdef PLANET_PROXY
    uniform mat4 planetProjection;
    uniform mat4 planetInverseProjection;
  #endif
  uniform vec2 planetViewportSize;
  #ifdef PLANET_ATMOSPHERE_FIELD
    uniform vec2 atmosphereFieldSize;
  #endif

  struct ViewRay {
    vec3 towardCamera;
    vec3 closestPoint;
    float radialSquared;
  };

  ViewRay viewRay() {
    #ifdef PLANET_PROXY
      // Derive the exact pixel ray instead of interpolating a varying across
      // rasterizer-snapped quad vertices. This also handles off-axis views.
      #ifdef PLANET_ATMOSPHERE_FIELD
        vec2 ndc = 2.0 * gl_FragCoord.xy / atmosphereFieldSize - 1.0;
      #else
        vec2 ndc = 2.0 * gl_FragCoord.xy / planetViewportSize - 1.0;
      #endif
      vec4 unprojected = planetInverseProjection * vec4(ndc, 0.0, 1.0);
      vec3 towardCamera = perspective ? normalize(-unprojected.xyz) : vec3(0.0, 0.0, 1.0);
      vec3 planePoint = perspective ? unprojected.xyz * (centerInView.z / unprojected.z)
        : vec3(unprojected.xy / unprojected.w, centerInView.z);
      vec3 point = (planePoint - centerInView) / bodyRadius;
    #else
      vec3 towardCamera = perspective ? normalize(-viewPoint) : vec3(0.0, 0.0, 1.0);
      vec3 point = (viewPoint - centerInView) / bodyRadius;
    #endif
    vec3 closestPoint = point - dot(point, towardCamera) * towardCamera;
    return ViewRay(towardCamera, closestPoint, dot(closestPoint, closestPoint));
  }

  #ifdef PLANET_PROXY
    vec3 sphereFront(ViewRay ray, float radius) {
      return ray.closestPoint + sqrt(max(0.0, radius * radius - ray.radialSquared)) * ray.towardCamera;
    }
    void writePlanetDepth(vec3 point) {
      vec4 clip = planetProjection * vec4(centerInView + bodyRadius * point, 1.0);
      gl_FragDepth = 0.5 + 0.5 * clip.z / clip.w;
    }
  #endif
`;

const optics = /* glsl */ `
  // Standalone shader consumers without explicit media definitions keep
  // the general path; production supplies the exact media classification.
  #ifndef ATMOSPHERE_CLOUDS
    #define ATMOSPHERE_CLOUDS 1
  #endif
  #ifndef ATMOSPHERE_AURORAS
    #define ATMOSPHERE_AURORAS 1
  #endif
  #ifndef ATMOSPHERE_HYDROGEN
    #define ATMOSPHERE_HYDROGEN 2
  #endif
  ${solarOptics}
  ${planetViewRay}
  const int MAX_SOLAR_LIGHTS = 2;
  uniform int solarCount;
  uniform vec3 sunDirection[MAX_SOLAR_LIGHTS];
  uniform vec3 bodySunDirection[MAX_SOLAR_LIGHTS];
  uniform vec3 sunlight[MAX_SOLAR_LIGHTS];
  uniform float solarAngularRadius[MAX_SOLAR_LIGHTS];
  uniform float radianceScale;
  uniform float planetGain;
  vec3 safeCapturedRadiance(vec3 light) {
    return light * min(1.0, 16000.0 / max(1.0, max(light.r, max(light.g, light.b))));
  }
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
    bool isHydrogenAurora(int layer) {
      #if ATMOSPHERE_HYDROGEN == 2
        return hydrogenAuroras[layer];
      #else
        return ATMOSPHERE_HYDROGEN == 1;
      #endif
    }
  #endif
  #if ATMOSPHERE_BOUNDARIES > 0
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

    #if ATMOSPHERE_CLOUDS == 1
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
      if (weather.r <= 0.0 || sampleHeight >= maximumTop) return vec2(0.0);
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

    #endif
    #if ATMOSPHERE_AURORAS == 1
    ${auroraShader}
    #endif

    #if ATMOSPHERE_CLOUDS == 1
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
        if (parameters.y >= 0.0 || parameters.z <= 0.0) continue;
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
  #endif

  struct ScatteringPhase {
    vec3 rayleigh[MAX_SOLAR_LIGHTS];
    vec3 mie[MAX_SOLAR_LIGHTS];
    vec2 sunBase;
    vec2 sunSlope;
    vec3 bodyClosest;
    vec3 bodySlope;
    vec4 columnRay;
    bool hasMolecularScattering;
    bool hasAerosolScattering;
    #if ATMOSPHERE_LAYERS > 0 && ATMOSPHERE_AURORAS == 1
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
    phase.columnRay = viewColumnRay(ray.radialSquared);
    phase.hasMolecularScattering = any(greaterThan(molecularCoefficient, vec3(0.0)));
    phase.hasAerosolScattering = any(greaterThan(aerosolScattering, vec3(0.0)));
    #if ATMOSPHERE_LAYERS > 0 && ATMOSPHERE_AURORAS == 1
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

  // A conservative bound on the stellar disk visibility over a whole
  // solid-planet interval. The horizon dip and radius are largest at one
  // of its endpoints, and the solar projection is affine along the ray.
  bool mayReceiveScatteredLight(ViewRay ray, ScatteringPhase phase, float front, float back) {
    if (!phase.hasMolecularScattering && !phase.hasAerosolScattering) return false;
    float maxRadiusSquared = max(1.0, ray.radialSquared + max(front * front, back * back));
    float maxRadius = sqrt(maxRadiusSquared);
    float maxHorizon = sqrt(maxRadiusSquared - 1.0);
    for (int source = 0; source < solarCount; source++) {
      if (!any(greaterThan(sunlight[source], vec3(0.0)))) continue;
      float maxAlong = max(phase.sunBase[source] + front * phase.sunSlope[source],
        phase.sunBase[source] + back * phase.sunSlope[source]);
      // Keep a rounding guard at the edge of the stellar penumbra.
      if (maxAlong + maxHorizon > -solarAngularRadius[source] * maxRadius - 1e-5) return true;
    }
    return false;
  }

  // Reduce source-sampling density only for near-normal, well-lit clear
  // columns. Bound the minimum solar elevation over the entire interval,
  // not just its midpoint, so no terminator or penumbra is undersampled.
  float smoothClearColumnWeight(ViewRay ray, ScatteringPhase phase, float front, float back) {
    if (ray.radialSquared >= 0.65) return 0.0;
    float maxRadius = sqrt(max(1.0, ray.radialSquared + max(front * front, back * back)));
    float minimumElevation = 1.0;
    for (int source = 0; source < solarCount; source++) {
      if (!any(greaterThan(sunlight[source], vec3(0.0)))) continue;
      float minimumAlong = min(phase.sunBase[source] + front * phase.sunSlope[source],
        phase.sunBase[source] + back * phase.sunSlope[source]);
      if (minimumAlong <= 0.0) return 0.0;
      minimumElevation = min(minimumElevation,
        minimumAlong / maxRadius - solarAngularRadius[source]);
    }
    return (1.0 - smoothstep(0.35, 0.65, ray.radialSquared))
      * smoothstep(0.55, 0.85, minimumElevation);
  }

  // All media share the same column-difference and homogeneous-step
  // transport equation. The source sampling budget resolves spatial detail,
  // not a choice between an optimized and a legacy integrator.
  void traceMedium(ViewRay ray, ScatteringPhase phase, float front, float back, float totalLength,
    float raySampleScale, inout AtmosphereColumn previous, inout AtmosphereSample result) {
    if (front <= back || !any(greaterThan(result.transmission, vec3(0.0)))) return;
    float viewSteps = ceil(18.0 * (front - back) / totalLength) * raySampleScale;
    #if ATMOSPHERE_LAYERS > 0
      bool inLayer = false;
      bool activeCloud = false;
      bool activeAurora = false;
      #if ATMOSPHERE_AURORAS == 1
        vec3 magneticClosest = phase.magneticClosest;
        vec3 magneticSlope = phase.magneticSlope;
      #endif
      bool activeLayers[ATMOSPHERE_LAYERS];
      for (int layer = 0; layer < ATMOSPHERE_LAYERS; layer++) activeLayers[layer] = false;
      if (weatherReady) {
        float midpoint = 0.5 * (front + back);
        float midRadius = sqrt(max(0.0, ray.radialSquared + midpoint * midpoint));
        #if ATMOSPHERE_AURORAS == 1
          vec2 magneticBack = (magneticClosest + back * magneticSlope).xz;
          vec2 magneticSpan = magneticSlope.xz * (front - back);
          float maxRadius = sqrt(ray.radialSquared + max(front * front, back * back));
          float minimumFootprint = auroraMinimumFootprint(magneticBack, magneticSpan, maxRadius);
        #endif
        for (int layer = 0; layer < ATMOSPHERE_LAYERS; layer++) {
          vec4 parameters = layerParameters[layer];
          if (midRadius <= parameters.x || midRadius >= parameters.x + parameters.w) continue;
          #if ATMOSPHERE_CLOUDS == 0
            const bool cloud = false;
          #elif ATMOSPHERE_AURORAS == 0
            const bool cloud = true;
          #else
            bool cloud = parameters.y < 0.0;
          #endif
          if (cloud && parameters.z <= 0.0) continue;
          #if ATMOSPHERE_AURORAS == 1
          if (cloud || mayCrossAurora(minimumFootprint, parameters, isHydrogenAurora(layer))) {
          #else
          {
          #endif
            activeLayers[layer] = true;
            inLayer = true;
            activeCloud = activeCloud || cloud;
            activeAurora = activeAurora || !cloud;
            float samples = 5.0;
            #if ATMOSPHERE_AURORAS == 1
            if (!cloud) {
              // Integrated Gaussian bands do not need a midpoint sample
              // at every narrow emission peak. Retain longitude resolution
              // for winding curtains, with extra samples on grazing rays.
              samples = max(clamp(ceil(6.0 * (front - back) / parameters.w), 6.0, 24.0),
                auroraLongitudeSamples(magneticBack + magneticSpan, magneticBack));
            }
            #endif
            viewSteps = max(samples * mix(1.0, raySampleScale, cloud ? 0.8 : 0.25), viewSteps);
          }
        }
      }
    #endif
    // With no illuminated scattering, cloud/deck extinction or emission,
    // transport is purely absorptive. Integrate the same cumulative radial
    // column once instead of stepping through zero source radiance.
    bool hasLocalMedia = false;
    #if ATMOSPHERE_LAYERS > 0
      hasLocalMedia = inLayer;
    #endif
    if (!gasGiant && !hasLocalMedia
      && (emissionLayer.y == 0.0 || all(equal(emission, vec3(0.0))))
      && !mayReceiveScatteredLight(ray, phase, front, back)) {
      AtmosphereColumn next = viewColumnAt(phase.columnRay, back);
      float orientation = front > 0.0 ? 1.0 : -1.0;
      vec3 integrated = max(vec3(0.0), orientation * (next.optical.rgb - previous.optical.rgb)) * phase.columnRay.w;
      result.transmission *= exp(-extinction(integrated * scaleHeights));
      previous = next;
      if (all(lessThan(result.transmission, vec3(1e-8)))) result.transmission = vec3(0.0);
      return;
    }
    viewSteps = max(3.0, ceil(viewSteps * sampleQuality));
    // Gas extinction is already integrated by the radial-column LUT.
    // In optically thin, slowly varying daylight, fewer source evaluations
    // suffice; use the same transport equation and keep the full-resolution
    // pixel ray. Never reduce the sampling of cloud, aurora, airglow or deck.
    bool hasEndColumn = false;
    AtmosphereColumn endColumn;
    if (!gasGiant && !hasLocalMedia
      && (emissionLayer.y == 0.0 || all(equal(emission, vec3(0.0))))) {
      float smoothWeight = smoothClearColumnWeight(ray, phase, front, back);
      if (smoothWeight > 0.0) {
        endColumn = viewColumnAt(phase.columnRay, back);
        hasEndColumn = true;
        float signColumn = front > 0.0 ? 1.0 : -1.0;
        vec3 column = max(vec3(0.0), signColumn * (endColumn.optical.rgb - previous.optical.rgb)) * phase.columnRay.w;
        vec3 depth = extinction(column * scaleHeights);
        float maxDepth = max(depth.r, max(depth.g, depth.b));
        float thin = 1.0 - smoothstep(0.06, 0.22, maxDepth);
        viewSteps = max(2.0, ceil(viewSteps * (1.0 - 0.5 * smoothWeight * thin)));
      }
    }
    float stepSize = (front - back) / viewSteps;
    // Body coordinates are affine along the ray. Reuse the two transformed
    // vectors for all volume samples rather than multiplying a matrix per step.
    vec3 bodyClosest = phase.bodyClosest;
    vec3 bodySlope = phase.bodySlope;
    #if ATMOSPHERE_LAYERS > 0 && ATMOSPHERE_AURORAS == 1
      vec3 magneticStep = magneticSlope * stepSize;
    #endif

    float orientation = front > 0.0 ? 1.0 : -1.0;
    float halfChord = phase.columnRay.w;

    for (int index = 0; index < int(viewSteps); index++) {
      float z = front - (float(index) + 0.5) * stepSize;
      float radiusSquared = ray.radialSquared + z * z;
      float radius = sqrt(radiusSquared);
      bool lastStep = index + 1 == int(viewSteps);
      float end = lastStep ? back : front - float(index + 1) * stepSize;
      AtmosphereColumn next;
      if (lastStep && hasEndColumn) next = endColumn;
      else next = viewColumnAt(phase.columnRay, end);
      vec4 integrated = max(vec4(0.0), orientation * (next.optical - previous.optical)) * halfChord;
      float airglowColumn = max(0.0, orientation * (next.airglow - previous.airglow)) * halfChord * emissionLayer.y;
      previous = next;
      vec3 segment = integrated.rgb * scaleHeights;
      vec3 gasExtinction = extinction(segment);
      // The radial table contains no deck column for solid worlds.
      // Make that physical zero visible to the shader compiler so all
      // deck illumination and terrain sampling disappear from these programs.
      float deckDepth = gasGiant ? integrated.a : 0.0;
      float cloudDepth = 0.0;
      vec3 cloudLight[MAX_SOLAR_LIGHTS];
      for (int source = 0; source < MAX_SOLAR_LIGHTS; source++) cloudLight[source] = vec3(0.0);
      vec3 auroraLight = vec3(0.0);
      vec2 solarAlong = phase.sunBase + z * phase.sunSlope;
      float inverseRadius = 1.0 / max(1e-8, radius);
      #if ATMOSPHERE_LAYERS > 0
        if (inLayer) {
          #if ATMOSPHERE_CLOUDS == 1
            vec3 direction = activeCloud ? normalize(bodyClosest + z * bodySlope) : vec3(0.0);
            vec2 cloudBaseUv = activeCloud ? terrainUv(direction) : vec2(0.0);
            vec3 cloudParcel = activeCloud && cloudDetail ? rotatedCloudParcel(direction) : direction;
          #endif
          vec2 normalSun = solarAlong * inverseRadius;
          #if ATMOSPHERE_AURORAS == 1
            vec3 magneticDirection = activeAurora ? normalize(magneticClosest + z * magneticSlope) : vec3(0.0);
            float elevation = solarCount > 0 ? max(-1.0, normalSun.x) : -1.0;
            if (solarCount > 1) elevation = max(elevation, normalSun.y);
          #endif
          for (int layer = 0; layer < ATMOSPHERE_LAYERS; layer++) {
            if (!activeLayers[layer]) continue;
            vec4 parameters = layerParameters[layer];
            if (radius <= parameters.x || radius >= parameters.x + parameters.w) continue;
            #if ATMOSPHERE_AURORAS == 1
            if (parameters.y >= 0.0) {
              float night = 1.0 - smoothstep(-.25, .3, elevation);
              float visibility = isHydrogenAurora(layer) ? 1.0 : mix(${auroraMorphologies.terrestrial.nightFloor.toFixed(2)}, 1.0, night);
              auroraLight += auroraEmission(magneticDirection, radius, magneticStep, layer) * (stepSize * visibility);
              continue;
            }
            #endif
            #if ATMOSPHERE_CLOUDS == 1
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
            #endif
          }
        }
      #endif
      // Exact transport for a constant source per optical depth within this
      // interval. Gas, cloud, deck and both emissions use the same weight.
      vec3 opticalDepth = gasExtinction + vec3(deckDepth + cloudDepth);
      vec3 through = exp(-opticalDepth);
      vec3 meanThrough = mix(1.0 - opticalDepth * (0.5 - opticalDepth / 6.0),
        (1.0 - through) / max(opticalDepth, vec3(1e-6)), step(vec3(.001), opticalDepth));
      vec3 intervalLight = auroraLight + emission * airglowColumn;
      bool illuminated = false;
      vec3 deckIllumination = vec3(0.0);
      vec3 cloudIllumination = vec3(0.0);
      float visibilityRadius = max(1.0, radius);
      float horizonDip = gasGiant ? 0.0 : sqrt(1.0 - 1.0 / max(1.0, radiusSquared));
      // When this interval has no scattering or illuminated emission, the
      // solar lookup cannot affect the transport. Airglow and aurora remain
      // independent sources, and all absorption is retained.
      bool needsDeckLight = deckDepth > 0.0002;
      bool needsCloudLight = cloudDepth > 0.0001;
      bool needsGasLight = (segment.x > 0.0 && phase.hasMolecularScattering)
        || (segment.y > 0.0 && phase.hasAerosolScattering);
      float solarRow = 0.0;
      bool solarRowReady = false;
      for (int source = 0; source < solarCount; source++) {
        if (!needsGasLight && !needsDeckLight && !needsCloudLight) break;
        if (!any(greaterThan(sunlight[source], vec3(0.0)))) continue;
        float alongSun = solarAlong[source];
        float visibleSun = sunVisibility(alongSun, visibilityRadius, horizonDip, source);
        if (visibleSun <= 0.0) continue;
        if (!solarRowReady) {
          solarRow = solarTableRow(radius);
          solarRowReady = true;
        }
        vec3 direct = sunTransmission(radiusSquared, inverseRadius, alongSun, solarRow) * visibleSun * sunlight[source];
        if (!any(greaterThan(direct, vec3(0.0)))) continue;
        illuminated = true;
        if (needsGasLight) intervalLight += direct * (phase.rayleigh[source] * segment.x + phase.mie[source] * segment.y);
        if (needsDeckLight) deckIllumination += direct;
        if (needsCloudLight) cloudIllumination += cloudLight[source] * direct;
      }
      if (illuminated && needsDeckLight) {
        vec2 uv = cloudUv(normalize(bodyClosest + z * bodySlope), atmosphereMotion.x, atmosphereMotion.y);
        vec3 color = sRGBTransferEOTF(textureLod(terrain, uv, 0.0)).rgb;
        intervalLight += deckDepth * color * deckIllumination;
      }
      if (needsCloudLight) intervalLight += cloudIllumination;
      result.light += result.transmission * meanThrough * intervalLight;
      result.transmission *= through;
      // A small residual can still show a bright HDR star through an opaque column.
      if (all(lessThan(result.transmission, vec3(1e-8)))) {
        result.transmission = vec3(0.0);
        break;
      }
    }
  }


  AtmosphereSample traceAtmosphere(ViewRay ray, float back) {
    float front = sqrt(max(0.0, atmosphereRadius * atmosphereRadius - ray.radialSquared));
    float sampleLength = front - back;
    if (gasGiant && back < 0.0) {
      float outsideDeck = smoothstep(opaqueDeckRadius() * opaqueDeckRadius(), pow(1.0 + 3.0 * cloudDeckScaleHeight(), 2.0), ray.radialSquared);
      sampleLength = mix(front, sampleLength, outsideDeck);
    }
    sampleLength = max(0.00001, sampleLength);
    float cursor = front;
    AtmosphereSample result = AtmosphereSample(vec3(0.0), vec3(1.0));
    ScatteringPhase phase = scatteringPhase(ray);
    AtmosphereColumn previous = AtmosphereColumn(vec4(0.0), 0.0);
    // Keep grazing rays dense, where extinction shapes the limb and a star may
    // shine through the atmospheric column behind the planet.
    float limbStart = gasGiant ? 0.46 : 0.60;
    float limbEnd = gasGiant ? 0.82 : 0.97;
    float raySampleScale = mix(gasGiant ? 0.56 : 0.42, 0.88, smoothstep(limbStart, limbEnd, ray.radialSquared));

    // Stream the same ordered shell events and tangent split through ONE
    // static integration call site. Shader compilers otherwise inline
    // traceMedium into both tangent branches, each boundary and the tail.
    // Keep the pending endpoint when a shell spans the tangent.
    int event = 0;
    float endpoint = back;
    bool pendingEndpoint = false;
    for (int interval = 0; interval < ATMOSPHERE_BOUNDARIES * 2 + 2; interval++) {
      if (!pendingEndpoint) {
        endpoint = back;
        #if ATMOSPHERE_BOUNDARIES > 0
          while (event < ATMOSPHERE_BOUNDARIES * 2) {
            int current = event++;
            bool nearSide = current < ATMOSPHERE_BOUNDARIES;
            float radius = layerBoundaries[nearSide ? current : ATMOSPHERE_BOUNDARIES * 2 - 1 - current];
            float squaredDepth = radius * radius - ray.radialSquared;
            if (squaredDepth <= 0.0) continue;
            float depth = sqrt(squaredDepth) * (nearSide ? 1.0 : -1.0);
            if (depth < back) {
              event = ATMOSPHERE_BOUNDARIES * 2;
              break;
            }
            endpoint = depth;
            break;
          }
        #endif
      }
      bool splitTangent = cursor > 0.0 && endpoint < 0.0;
      float next = splitTangent ? 0.0 : endpoint;
      traceMedium(ray, phase, cursor, next, sampleLength, raySampleScale, previous, result);
      cursor = next;
      if (!any(greaterThan(result.transmission, vec3(0.0)))) return result;
      pendingEndpoint = splitTangent;
      if (!pendingEndpoint && endpoint == back) break;
    }
    return result;
  }

`;

// Screen-space atmospheric radiance/transmission at a fixed fractional
// resolution. Only the smooth interior of a large body is cached; the
// original integrator handles silhouettes and sharp field gradients.
const atmosphereFieldLookup = /* glsl */ `
  uniform bool atmosphereFieldReady;
  uniform sampler2D atmosphereFieldLight;
  uniform sampler2D atmosphereFieldTransmission;
  uniform vec2 atmosphereFieldSize;

  bool lookupAtmosphereField(ViewRay ray, out AtmosphereSample value) {
    if (!atmosphereFieldReady) return false;
    float interior = gasGiant ? opaqueDeckRadius() : 1.0;
    if (ray.radialSquared >= interior * interior * .94) return false;
    vec2 uv = gl_FragCoord.xy / planetViewportSize;
    vec2 p = uv * atmosphereFieldSize - .5;
    ivec2 size = ivec2(atmosphereFieldSize);
    ivec2 a = clamp(ivec2(floor(p)), ivec2(0), size - 1);
    ivec2 b = clamp(ivec2(floor(p)) + 1, ivec2(0), size - 1);
    vec4 l00 = texelFetch(atmosphereFieldLight, a, 0);
    vec4 l10 = texelFetch(atmosphereFieldLight, ivec2(b.x, a.y), 0);
    vec4 l01 = texelFetch(atmosphereFieldLight, ivec2(a.x, b.y), 0);
    vec4 l11 = texelFetch(atmosphereFieldLight, b, 0);
    if (min(min(l00.a, l10.a), min(l01.a, l11.a)) < .99) return false;
    vec3 lo = min(min(l00.rgb, l10.rgb), min(l01.rgb, l11.rgb));
    vec3 hi = max(max(l00.rgb, l10.rgb), max(l01.rgb, l11.rgb));
    // Refine high-contrast cloud/aurora edges at the native pixel ray.
    if (any(greaterThan(hi - lo, vec3(.0015) + .06 * hi))) return false;
    vec3 t00 = texelFetch(atmosphereFieldTransmission, a, 0).rgb;
    vec3 t10 = texelFetch(atmosphereFieldTransmission, ivec2(b.x, a.y), 0).rgb;
    vec3 t01 = texelFetch(atmosphereFieldTransmission, ivec2(a.x, b.y), 0).rgb;
    vec3 t11 = texelFetch(atmosphereFieldTransmission, b, 0).rgb;
    vec3 tLo = min(min(t00, t10), min(t01, t11));
    vec3 tHi = max(max(t00, t10), max(t01, t11));
    if (any(greaterThan(tHi - tLo, vec3(.012)))) return false;
    vec2 f = fract(p);
    vec3 light = mix(mix(l00.rgb, l10.rgb, f.x), mix(l01.rgb, l11.rgb, f.x), f.y);
    value.light = light / max(1e-20, planetGain * radianceScale);
    value.transmission = mix(mix(t00, t10, f.x), mix(t01, t11, f.x), f.y);
    return true;
  }

  AtmosphereSample sampleAtmosphere(ViewRay ray, float back) {
    AtmosphereSample result;
    if (lookupAtmosphereField(ray, result)) return result;
    return traceAtmosphere(ray, back);
  }
`;

export const atmosphereFieldVertex = /* glsl */ `
  varying vec3 viewPoint;
  void main() {
    viewPoint = vec3(0.0);
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

export const atmosphereFieldShader = /* glsl */ `
  ${optics}
  layout(location = 1) out highp vec4 fieldTransmission;
  void main() {
    ViewRay ray = viewRay();
    float interior = gasGiant ? opaqueDeckRadius() : 1.0;
    if (ray.radialSquared >= interior * interior * .98) {
      gl_FragColor = vec4(0.0);
      fieldTransmission = vec4(1.0);
      return;
    }
    float back = sqrt(max(0.0, interior * interior - ray.radialSquared));
    AtmosphereSample result = traceAtmosphere(ray, back);
    vec3 light = result.light * planetGain * radianceScale;
    bool valid = all(greaterThanEqual(light, vec3(0.0))) && all(lessThan(light, vec3(60000.0)));
    gl_FragColor = valid ? vec4(light, 1.0) : vec4(0.0);
    fieldTransmission = vec4(result.transmission, 1.0);
  }
`;

export const surfaceShader = /* glsl */ `
  ${optics}
  ${atmosphereFieldLookup}
  varying vec3 localPoint;
  uniform samplerCube surfaceTerrain;
  uniform samplerCube liquidMask;
  uniform bool hasLiquid;
  uniform vec2 liquidOptics;
  ${liquidReflectionShader}
  ${terrainHorizonLookup}

  const float terrainHeightScale = ${terrainRelief.heightScale};

  vec3 surfaceNormal(vec3 point, float elevation, vec3 normal) {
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
      float sampleRadiusSquared = dot(samplePoint, samplePoint);
      // Reject the unobstructed ray before taking a square root or sampling
      // terrain. The bound is identical to rayHeight > terrainHeightScale.
      if (sampleRadiusSquared > (1.0 + terrainHeightScale) * (1.0 + terrainHeightScale)) break;
      float sampleRadius = sqrt(sampleRadiusSquared);
      float rayHeight = sampleRadius - 1.0;
      float blocker = textureGrad(surfaceTerrain, surfaceTextureDirection(samplePoint / max(1e-8, sampleRadius)), dx, dy).a * terrainHeightScale;
      float penumbra = ${terrainRelief.shadowBias} + distance * solarAngularRadius[source];
      visibility = min(visibility, smoothstep(-penumbra, penumbra, rayHeight - blocker + ${terrainRelief.shadowBias}));
      if (visibility <= 0.0) break;
    }
    return visibility;
  }

  void main() {
    ViewRay ray = viewRay();
    #ifdef PLANET_PROXY
      vec3 point = sphereFront(ray, 1.0);
      vec3 direction = normalize(viewToBody * point);
    #else
      vec3 point = (viewPoint - centerInView) / bodyRadius;
      vec3 direction = normalize(localPoint);
    #endif
    vec3 textureDirection = surfaceTextureDirection(direction);
    vec3 dx = dFdx(textureDirection);
    vec3 dy = dFdy(textureDirection);
    vec4 texel = textureGrad(surfaceTerrain, textureDirection, dx, dy);
    vec3 radialNormal = normalize(point);
    vec3 normal = surfaceNormal(point, texel.a, radialNormal);
    #ifdef PLANET_PROXY
      // Derivatives above are evaluated before silhouette discard.
      if (ray.radialSquared >= 1.0) discard;
      writePlanetDepth(point);
    #endif
    vec3 albedo = sRGBTransferEOTF(texel).rgb;
    // Approximate diffuse stellar sky irradiation, independent of camera mode.
    vec3 illumination = vec3(${referenceSkyIrradiance.toExponential(8)});
    if (atmosphereRadius > 1.0) illumination *= exp(-extinction(scaleHeights));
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
      if (!any(greaterThan(sunlight[source], vec3(0.0)))) continue;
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
      // Neither terrain shadowing nor cloud attenuation can restore light
      // lost in an already opaque solar column.
      if (!any(greaterThan(transmitted, vec3(0.0)))) continue;
      visibility *= terrainSunVisibility(direction, texel.a, dx, dy, source);
      // The reflected sky was accumulated above; a fully blocked direct ray
      // contributes no surface or liquid light regardless of its cloud column.
      if (visibility <= 0.0) continue;
      #if ATMOSPHERE_LAYERS > 0 && ATMOSPHERE_CLOUDS == 1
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
      AtmosphereSample atmosphere = sampleAtmosphere(ray, dot(point, ray.towardCamera));
      surface = surface * atmosphere.transmission + atmosphere.light;
    }
    gl_FragColor = vec4(safeCapturedRadiance(surface * planetGain * radianceScale), 0.0);
  }
`;

export const gasDeckShader = /* glsl */ `
  ${planetViewRay}
  #ifdef PLANET_DECK_BATCH
    flat varying vec3 scaleHeights;
  #else
    uniform vec3 scaleHeights;
  #endif
  ${gasDeckGeometry}

  void main() {
    ViewRay ray = viewRay();
    if (ray.radialSquared >= opaqueDeckRadius() * opaqueDeckRadius()) discard;
    #ifdef PLANET_PROXY
      // Match the unit-sphere depth convention of the original gas deck.
      writePlanetDepth(sphereFront(ray, 1.0));
    #endif
    gl_FragColor = vec4(0.0);
  }
`;

export const atmosphereShader = /* glsl */ `
  ${optics}
  ${atmosphereFieldLookup}

  void main() {
    ViewRay ray = viewRay();
    float radial = sqrt(ray.radialSquared);
    float edge = max(fwidth(radial), 0.0001);
    if (!gasGiant && radial < 1.0 - 0.75 * edge) {
      // The surface pass already includes this atmosphere. Zero source
      // radiance/opacity is an identity under the shell blend, which never
      // writes depth. Discard before proxy depth reconstruction.
      discard;
    }
    #ifdef PLANET_PROXY
      if (radial >= atmosphereRadius) discard;
      writePlanetDepth(sphereFront(ray, atmosphereRadius));
    #endif

    float deckIntersection = opaqueDeckRadius() * opaqueDeckRadius() - ray.radialSquared;
    float back = gasGiant && deckIntersection > 0.0
      ? sqrt(deckIntersection)
      : -sqrt(max(0.0, atmosphereRadius * atmosphereRadius - ray.radialSquared));
    AtmosphereSample atmosphere = sampleAtmosphere(ray, back);
    vec3 color = atmosphere.light * planetGain * radianceScale;
    float extinctionAlpha = 1.0 - dot(atmosphere.transmission, vec3(0.2126, 0.7152, 0.0722));
    float coverage = gasGiant ? 1.0 : smoothstep(1.0 - 0.75 * edge, 1.0, radial);
    // Add scattered light while attenuating the background only by optical extinction.
    gl_FragColor = vec4(safeCapturedRadiance(color * coverage), extinctionAlpha * coverage);
  }
`;
