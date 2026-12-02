import { terrainRelief } from './terrain';
import { cloudDeckScaleHeight } from './space-scene';
import { auroraCurtainCount, weatherHeight, weatherWidth } from './atmosphere-simulation';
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

const optics = /* glsl */ `
  varying vec3 viewPoint;
  uniform vec3 centerInView;
  uniform vec3 sunDirection;
  uniform vec3 sunlight;
  uniform float solarAngularRadius;
  uniform float bodyRadius;
  uniform float exposure;
  uniform float radianceScale;
  uniform float atmosphereRadius;
  uniform bool perspective;
  uniform vec3 scaleHeights;
  uniform vec3 molecularCoefficient;
  uniform vec3 aerosolExtinction;
  uniform vec3 aerosolScattering;
  uniform vec3 aerosolAsymmetry;
  uniform vec3 absorptionCoefficient;
  uniform vec3 emission;
  uniform vec2 emissionLayer;
  uniform bool gasGiant;
  uniform sampler2D terrain;
  uniform mat3 viewToBody;
  // Longitude drift in turns and the gas deck's weather phase in radians.
  uniform vec2 atmosphereMotion;

  const float cloudDeckScaleHeight = ${cloudDeckScaleHeight};
  // The remaining transmission at this depth is negligible.
  const float opaqueDeckRadius = 0.95;

  #if ATMOSPHERE_LAYERS > 0
    uniform sampler2D weatherMap;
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

  vec3 densities(float radius) {
    return exp(-max(0.0, radius - 1.0) / scaleHeights);
  }

  vec3 extinction(vec3 column) {
    return column.x * molecularCoefficient + column.y * aerosolExtinction + column.z * absorptionCoefficient;
  }

  float deckDensity(float radius) {
    return exp(clamp((1.0 - radius) / cloudDeckScaleHeight, -20.0, 5.0)) / cloudDeckScaleHeight;
  }
  uniform float sampleQuality;

  float sunVisibility(vec3 point) {
    if (gasGiant) return 1.0;
    float r2 = max(1.0, dot(point, point));
    float solarElevation = dot(point, sunDirection) / sqrt(r2);
    float horizonDip = sqrt(1.0 - 1.0 / r2);
    return smoothstep(-solarAngularRadius, solarAngularRadius, solarElevation + horizonDip);
  }

  vec3 sunTransmission(vec3 point) {
    float r2 = dot(point, point);
    float alongSun = dot(point, sunDirection);
    float outer = atmosphereRadius * atmosphereRadius;
    float distance = max(0.0, sqrt(max(0.0, outer - r2 + alongSun * alongSun)) - alongSun);
    float tangent = clamp(-alongSun, 0.0, distance);
    vec3 column = vec3(0.0);
    float deckColumn = 0.0;
    if (gasGiant && alongSun < 0.0 && r2 - alongSun * alongSun < opaqueDeckRadius * opaqueDeckRadius) {
      return vec3(0.0);
    }
    int lightSteps = int(ceil(8.0 * sampleQuality));
    for (int index = 0; index < 8; index++) {
      if (index >= lightSteps) break;
      // Cluster solar samples toward the tangent point when the path grazes the surface.
      float u = (float(index) + 0.5) / float(lightSteps);
      float right = tangent + (distance - tangent) * u * u;
      float rightRadius = length(point + right * sunDirection);
      vec3 sampleColumn = densities(rightRadius) * (distance - tangent);
      float sampleDeck = gasGiant ? deckDensity(rightRadius) * (distance - tangent) : 0.0;
      if (tangent > 0.0) {
        float left = tangent * (1.0 - u * u);
        float leftRadius = length(point + left * sunDirection);
        sampleColumn += densities(leftRadius) * tangent;
        if (gasGiant) sampleDeck += deckDensity(leftRadius) * tangent;
      }
      column += sampleColumn * (2.0 * u);
      deckColumn += sampleDeck * (2.0 * u);
    }
    return exp(-(extinction(column) + vec3(deckColumn)) / float(lightSteps));
  }

  struct AtmosphereSample {
    vec3 light;
    vec3 transmission;
  };

  #if ATMOSPHERE_LAYERS > 0
    float cloudNoise(vec3 p) {
      vec3 cell = floor(p);
      vec3 t = smoothstep(vec3(0.0), vec3(1.0), fract(p));
      vec4 corners = dot(cell, vec3(1.0, 57.0, 113.0)) + vec4(0.0, 1.0, 57.0, 58.0);
      vec4 values = mix(fract(sin(corners) * 4375.53), fract(sin(corners + 113.0) * 4375.53), t.z);
      return mix(mix(values.x, values.y, t.x), mix(values.z, values.w, t.x), t.y);
    }

    vec2 cloudWeather(vec3 direction, int layer) {
      vec2 uv = terrainUv(direction);
      uv.x += 0.5 / ${weatherWidth.toFixed(1)};
      uv.y = (float(layer) * ${weatherHeight.toFixed(1)} + 0.5 + uv.y * ${(weatherHeight - 1).toFixed(1)})
        / (float(ATMOSPHERE_LAYERS) * ${weatherHeight.toFixed(1)});
      vec2 weather = texture2D(weatherMap, uv).rg;
      if (weather.r > 0.0) {
        float drift = atmosphereMotion.x * 6.2831853;
        vec3 parcel = direction;
        parcel.xz = mat2(cos(drift), sin(drift), -sin(drift), cos(drift)) * parcel.xz;
        parcel += float(layer) * 2.74;
        float eddy = cloudNoise(parcel * 81.0);
        float wisps = cloudNoise(parcel * 227.0 + 1.8 * eddy);
        float detail = 0.68 * eddy + 0.32 * wisps - 0.5;
        weather.r = clamp(weather.r + detail * 1.6 * weather.r * (1.0 - weather.r), 0.0, 1.0);
        weather.g = clamp(weather.g + 0.22 * detail, 0.0, 1.0);
      }
      return weather;
    }

    float auroraBand(float height, vec3 profile) {
      float offset = (height - profile.x) / (height < profile.x ? profile.y : profile.z);
      return exp(-offset * offset);
    }

    float auroraSheet(float offset, float width, float arcStep) {
      // Approximate the average across one ray segment while preserving column light.
      float filteredWidth = sqrt(width * width + arcStep * arcStep / 6.0);
      float lateral = offset / filteredWidth;
      return exp(-lateral * lateral) * width / filteredWidth;
    }

    vec3 auroraEmission(vec3 direction, float radius, vec3 magneticStep, int layer) {
      vec4 parameters = layerParameters[layer];
      vec3 magnetic = bodyToMagnetic * direction;
      // Follow the dipole field line down to its footprint on the base of the curtain.
      float horizontal = max(1e-6, dot(magnetic.xz, magnetic.xz));
      float footCos = sqrt(parameters.x / radius * horizontal);
      float latitudeOffset = degrees(acos(clamp(footCos, 0.0, 1.0))) - parameters.y;
      if (abs(latitudeOffset) > 16.0) return vec3(0.0);
      float longitude = atan(magnetic.x, magnetic.z) / 6.2831853;
      float latitudeStep = degrees(footCos / sqrt(1.0 - footCos * footCos)) *
        (1.5 * dot(magnetic, magneticStep) - dot(magnetic.xz, magneticStep.xz) / horizontal) / radius;
      float longitudeStep = (magnetic.z * magneticStep.x - magnetic.x * magneticStep.z) /
        (6.2831853 * horizontal * radius);
      float row = float(layer) * ${weatherHeight.toFixed(1)} + (magnetic.y < 0.0 ? 0.5 : 1.5);
      float textureHeight = float(ATMOSPHERE_LAYERS) * ${weatherHeight.toFixed(1)};
      vec2 uv = vec2(longitude + .5 / ${weatherWidth.toFixed(1)}, row / textureHeight);
      float height = (radius - parameters.x) / parameters.w;
      float fade = smoothstep(0.0, .05, height) * (1.0 - smoothstep(.88, 1.0, height));
      bool hydrogen = hydrogenAuroras[layer];
      const vec3 offsets = vec3(${auroraBandOffsets.map(offset => offset.toFixed(1)).join(', ')});
      const vec3 strengths = vec3(${auroraBandStrengths.map(strength => strength.toFixed(2)).join(', ')});
      vec3 column = vec3(0.0);
      for (int curtain = 0; curtain < ${auroraCurtainCount}; curtain++) {
        vec2 sampleUv = uv + vec2(0.0, 2.0 * float(curtain) / textureHeight);
        vec4 arc = texture2D(weatherMap, sampleUv);
        float offset = latitudeOffset - offsets[curtain] - (arc.r * 2.0 - 1.0) * ${auroraLatitudeRange.toFixed(1)};
        if (abs(offset) > 3.2) continue;
        float nextCenter = texture2D(weatherMap, sampleUv + vec2(0.5 * longitudeStep, 0.0)).r;
        float arcStep = latitudeStep - (nextCenter - arc.r) * ${(4 * auroraLatitudeRange).toFixed(1)};
        float width = (hydrogen ? .23 : .15) + .12 * arc.b;
        float prompt = strengths[curtain] * arc.b * auroraSheet(offset, width, arcStep);
        column.x += prompt;
        if (!hydrogen) {
          float veil = auroraSheet(offset, width * 2.8, arcStep);
          column.y += strengths[curtain] * arc.g * veil;
          column.z += arc.a * arc.a * prompt;
        }
      }
      float scale = fade * parameters.z / parameters.w;
      if (hydrogen) {
        float profile = auroraBand(height, vec3(${auroraBands.hydrogen.join(', ')}));
        return layerColors[layer] * (scale * ${auroraBandScales.hydrogen.toFixed(2)} * profile * column.x);
      }
      float green = auroraBand(height, vec3(${auroraBands.oxygenGreen.join(', ')}));
      float red = auroraBand(height, vec3(${auroraBands.oxygenRed.join(', ')}));
      float nitrogen = auroraBand(height, vec3(${auroraBands.nitrogen.join(', ')}));
      return scale * (layerColors[layer] * (${auroraBandScales.oxygenGreen.toFixed(2)} * green * column.x)
        + upperColors[layer] * (${auroraBandScales.oxygenRed.toFixed(2)} * red * column.y)
        + vec3(${nitrogenColor.map(color => color.toFixed(2)).join(', ')}) * (${auroraBandScales.nitrogen.toFixed(2)} * nitrogen * column.z));
    }

    float cloudColumn(vec3 ground) {
      float column = 0.0;
      float towardSun = dot(ground, sunDirection);
      for (int layer = 0; layer < ATMOSPHERE_LAYERS; layer++) {
        vec4 parameters = layerParameters[layer];
        if (parameters.y >= 0.0) continue;
        float radius = parameters.x + parameters.w * 0.45;
        float depth = -towardSun + sqrt(max(0.0, radius * radius - dot(ground, ground) + towardSun * towardSun));
        vec3 normal = normalize(ground + depth * sunDirection);
        float coverage = cloudWeather(normalize(viewToBody * normal), layer).r;
        column += -log(max(0.025, 1.0 - coverage * parameters.z)) / max(0.2, dot(normal, sunDirection));
      }
      return column;
    }
  #endif

  void traceGas(ViewRay ray, float front, float back, float totalLength, inout AtmosphereSample result) {
    if (front <= back) return;
    float viewSteps = ceil(18.0 * (front - back) / totalLength);
    bool inLayer = false;
    #if ATMOSPHERE_LAYERS > 0
      float midRadius = length(ray.closestPoint + 0.5 * (front + back) * ray.towardCamera);
      for (int layer = 0; layer < ATMOSPHERE_LAYERS; layer++) {
        vec4 parameters = layerParameters[layer];
        if (midRadius > parameters.x && midRadius < parameters.x + parameters.w) {
          inLayer = true;
          float samples = parameters.y < 0.0 ? 5.0 : clamp(ceil(15.0 * (front - back) / parameters.w), 15.0, 64.0);
          viewSteps = max(samples, viewSteps);
        }
      }
    #endif
    viewSteps = max(1.0, ceil(viewSteps * sampleQuality));
    float stepSize = (front - back) / viewSteps;
    #if ATMOSPHERE_LAYERS > 0
      vec3 magneticStep = bodyToMagnetic * viewToBody * ray.towardCamera * stepSize;
    #endif

    // Photon travel is opposite to the direction toward the light. Phase factors
    // include pi because radiance here is relative to a white Lambertian surface.
    float cosine = dot(-sunDirection, ray.towardCamera);
    float rayleighPhase = 0.1875 * (1.0 + cosine * cosine);
    vec3 g2 = aerosolAsymmetry * aerosolAsymmetry;
    vec3 miePhase = 0.25 * (1.0 - g2)
      / pow(1.0 + g2 - 2.0 * aerosolAsymmetry * cosine, vec3(1.5));
    bool hasAirglow = any(greaterThan(emission, vec3(0.0)));

    for (int index = 0; index < int(viewSteps); index++) {
      float z = front - (float(index) + 0.5) * stepSize;
      vec3 point = ray.closestPoint + z * ray.towardCamera;
      float radius = length(point);
      vec3 segment = densities(radius) * stepSize;
      vec3 gasExtinction = extinction(segment);
      float deckDepth = gasGiant ? deckDensity(radius) * stepSize : 0.0;
      float cloudDepth = 0.0;
      vec3 cloudLight = vec3(0.0);
      vec3 auroraLight = vec3(0.0);
      #if ATMOSPHERE_LAYERS > 0
        if (inLayer) {
          vec3 normal = point / radius;
          vec3 direction = normalize(viewToBody * normal);
          for (int layer = 0; layer < ATMOSPHERE_LAYERS; layer++) {
            vec4 parameters = layerParameters[layer];
            if (radius <= parameters.x || radius >= parameters.x + parameters.w) continue;
            if (parameters.y >= 0.0) {
              float night = 1.0 - smoothstep(-.25, .3, dot(normal, sunDirection));
              float visibility = hydrogenAuroras[layer] ? 1.0 : mix(.16, 1.0, night);
              auroraLight += auroraEmission(direction, radius, magneticStep, layer) * (stepSize * visibility);
              continue;
            }
            vec2 weather = cloudWeather(direction, layer);
            float height = (radius - parameters.x) / parameters.w;
            // Denser columns rise higher, while the cloud base remains above the ground.
            float top = mix(0.35, 1.0, weather.g);
            float profile = smoothstep(0.0, 0.22, height) * (1.0 - smoothstep(top - 0.24, top, height));
            float opticalDepth = -log(max(0.025, 1.0 - weather.r * parameters.z));
            float opticalStep = opticalDepth * profile * stepSize / (parameters.w * (top - 0.23));
            float light = max(0.0, dot(normal, sunDirection));
            float shade = exp(-opticalDepth * max(0.0, top - height) / max(0.24, light));
            cloudDepth += opticalStep;
            cloudLight += layerColors[layer] * opticalStep * (0.025 + light * shade);
          }
        }
      #endif
      vec3 transmission = result.transmission * exp(-(gasExtinction + deckDepth + cloudDepth) * 0.5);
      result.light += transmission * auroraLight;
      float visibleSun = sunVisibility(point);
      vec3 direct = vec3(0.0);
      if (visibleSun > 0.0) {
        vec3 phaseWeighted = rayleighPhase * molecularCoefficient * segment.x
          + miePhase * aerosolScattering * segment.y;
        direct = sunTransmission(point) * visibleSun * sunlight;
        result.light += transmission * direct * phaseWeighted;
        if (deckDepth > 0.0002) {
          vec2 uv = cloudUv(normalize(viewToBody * point), atmosphereMotion.x, atmosphereMotion.y);
          vec3 color = sRGBTransferEOTF(texture2D(terrain, uv)).rgb;
          float coverage = 1.0 - exp(-deckDepth);
          result.light += result.transmission * exp(-gasExtinction * 0.5) * coverage * color * (0.012 + direct);
        }
      }
      if (cloudDepth > 0.0001) {
        result.light += result.transmission * exp(-(gasExtinction + deckDepth) * 0.5)
          * cloudLight * (0.006 + direct) * (1.0 - exp(-cloudDepth)) / cloudDepth;
      }
      if (hasAirglow) {
        float airglowHeight = (radius - 1.0 - emissionLayer.x) / emissionLayer.y;
        result.light += transmission * exp(-airglowHeight * airglowHeight) * emission * stepSize;
      }
      result.transmission *= exp(-gasExtinction - deckDepth - cloudDepth);
      if (max(result.transmission.r, max(result.transmission.g, result.transmission.b)) < 0.0001) break;
    }
  }


  AtmosphereSample traceAtmosphere(ViewRay ray, float back) {
    float front = sqrt(max(0.0, atmosphereRadius * atmosphereRadius - ray.radialSquared));
    float totalLength = max(0.00001, front - back);
    float cursor = front;
    AtmosphereSample result = AtmosphereSample(vec3(0.0), vec3(1.0));

    #if ATMOSPHERE_LAYERS > 0
      // Visit the near side from outside in, then the far side from inside out.
      for (int event = 0; event < ATMOSPHERE_BOUNDARIES * 2; event++) {
        bool nearSide = event < ATMOSPHERE_BOUNDARIES;
        float radius = layerBoundaries[nearSide ? event : ATMOSPHERE_BOUNDARIES * 2 - 1 - event];
        float squaredDepth = radius * radius - ray.radialSquared;
        if (squaredDepth <= 0.0) continue;
        float depth = sqrt(squaredDepth) * (nearSide ? 1.0 : -1.0);
        if (depth < back) break;
        traceGas(ray, cursor, depth, totalLength, result);
        cursor = depth;
      }
    #endif
    traceGas(ray, cursor, back, totalLength, result);
    return result;
  }

`;

export const surfaceShader = /* glsl */ `
  ${optics}
  varying vec3 localPoint;

  const float terrainHeightScale = ${terrainRelief.heightScale};

  vec3 surfaceNormal(vec3 point, float elevation) {
    vec3 normal = normalize(point);
    vec3 dx = dFdx(point);
    vec3 dy = dFdy(point);
    vec3 u = cross(dy, normal);
    vec3 v = cross(normal, dx);
    float determinant = dot(dx, u);
    if (abs(determinant) < 1e-9) return normal;
    vec3 slope = (dFdx(elevation) * u + dFdy(elevation) * v) / determinant;
    return normalize(normal - slope * terrainHeightScale);
  }

  float terrainSunVisibility(vec3 direction, float height, vec2 dx, vec2 dy) {
    vec3 light = normalize(viewToBody * sunDirection);
    vec3 origin = direction * (1.0 + height * terrainHeightScale);
    float visibility = 1.0;
    // Follow the light ray above the sphere and compare it with nearby terrain.
    for (int step = 0; step < ${terrainRelief.shadowSteps}; ++step) {
      float index = float(step);
      float distance = ${terrainRelief.shadowStart} + ${terrainRelief.shadowStepScale} * index * index;
      vec3 samplePoint = origin + light * distance;
      float rayHeight = length(samplePoint) - 1.0;
      if (rayHeight > terrainHeightScale) break;
      float blocker = textureGrad(terrain, terrainUv(normalize(samplePoint)), dx, dy).a * terrainHeightScale;
      float penumbra = ${terrainRelief.shadowBias} + distance * solarAngularRadius;
      visibility = min(visibility, smoothstep(-penumbra, penumbra, rayHeight - blocker + ${terrainRelief.shadowBias}));
      if (visibility <= 0.0) break;
    }
    return visibility;
  }

  void main() {
    ViewRay ray = viewRay();
    vec3 point = (viewPoint - centerInView) / bodyRadius;
    vec3 direction = normalize(localPoint);
    vec2 uv = terrainUv(direction);
    vec2 dx = dFdx(uv);
    vec2 dy = dFdy(uv);
    // Use the short longitude difference across the wrap seam when selecting mip levels.
    dx.x -= round(dx.x);
    dy.x -= round(dy.x);
    vec4 texel = textureGrad(terrain, uv, dx, dy);
    vec3 albedo = sRGBTransferEOTF(texel).rgb;
    float direct = max(0.0, dot(surfaceNormal(point, texel.a), sunDirection));
    float visibility = sunVisibility(normalize(point));
    if (visibility > 0.0 && direct > 0.0) visibility *= terrainSunVisibility(direction, texel.a, dx, dy);
    vec3 transmitted = atmosphereRadius > 1.0 && direct > 0.0 ? sunTransmission(point) : vec3(1.0);
    #if ATMOSPHERE_LAYERS > 0
      if (direct > 0.0) transmitted *= exp(-cloudColumn(point));
    #endif
    vec3 surface = albedo * (0.008 + direct * visibility * sunlight * transmitted);
    if (atmosphereRadius > 1.0) {
      AtmosphereSample atmosphere = traceAtmosphere(ray, dot(point, ray.towardCamera));
      surface = surface * atmosphere.transmission + atmosphere.light;
    }
    gl_FragColor = vec4(surface * exposure * radianceScale, 0.0);
  }
`;

export const atmosphereShader = /* glsl */ `
  ${optics}

  void main() {
    ViewRay ray = viewRay();
    float radial = sqrt(ray.radialSquared);
    float edge = max(fwidth(radial), 0.0001);
    if (!gasGiant && radial < 1.0 - 0.75 * edge) discard;

    float back = gasGiant && radial < opaqueDeckRadius
      ? sqrt(opaqueDeckRadius * opaqueDeckRadius - ray.radialSquared)
      : -sqrt(max(0.0, atmosphereRadius * atmosphereRadius - ray.radialSquared));
    AtmosphereSample atmosphere = traceAtmosphere(ray, back);
    vec3 color = atmosphere.light * exposure * radianceScale;
    float extinctionAlpha = 1.0 - dot(atmosphere.transmission, vec3(0.2126, 0.7152, 0.0722));
    float coverage = gasGiant ? 1.0 : smoothstep(1.0 - 0.75 * edge, 1.0, radial);
    // Add scattered light while attenuating the background only by optical extinction.
    gl_FragColor = vec4(color * coverage, extinctionAlpha * coverage);
  }
`;
