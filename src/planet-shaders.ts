import { cloudDeckScaleHeight } from './space-scene';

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

  const float cloudDeckScaleHeight = ${cloudDeckScaleHeight};
  // The remaining transmission at this depth is negligible.
  const float opaqueDeckRadius = 0.95;

  #if ATMOSPHERE_LAYERS > 0
    uniform sampler2D atmosphereMask;
    uniform vec3 layerColors[ATMOSPHERE_LAYERS];
    uniform vec3 layerParameters[ATMOSPHERE_LAYERS];
    uniform float layerTextureHeight;
  #endif

  vec2 terrainUv(vec3 direction) {
    return vec2(atan(direction.x, direction.z) / 6.2831853,
      asin(clamp(-direction.y, -1.0, 1.0)) / 3.14159265 + 0.5);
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

  vec3 densities(vec3 point) {
    return exp(-max(0.0, length(point) - 1.0) / scaleHeights);
  }

  vec3 extinction(vec3 column) {
    return column.x * molecularCoefficient + column.y * aerosolExtinction + column.z * absorptionCoefficient;
  }

  float deckDensity(vec3 point) {
    return exp(clamp((1.0 - length(point)) / cloudDeckScaleHeight, -20.0, 5.0)) / cloudDeckScaleHeight;
  }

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
    const int lightSteps = 8;
    for (int index = 0; index < lightSteps; index++) {
      // Cluster solar samples toward the tangent point when the path grazes the surface.
      float u = (float(index) + 0.5) / float(lightSteps);
      float right = tangent + (distance - tangent) * u * u;
      vec3 rightPoint = point + right * sunDirection;
      vec3 sampleColumn = densities(rightPoint) * (distance - tangent);
      float sampleDeck = gasGiant ? deckDensity(rightPoint) * (distance - tangent) : 0.0;
      if (tangent > 0.0) {
        float left = tangent * (1.0 - u * u);
        vec3 leftPoint = point + left * sunDirection;
        sampleColumn += densities(leftPoint) * tangent;
        if (gasGiant) sampleDeck += deckDensity(leftPoint) * tangent;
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

  void traceGas(ViewRay ray, float front, float back, float totalLength, inout AtmosphereSample result) {
    if (front <= back) return;
    float viewSteps = ceil(18.0 * (front - back) / totalLength);
    float stepSize = (front - back) / viewSteps;

    // Photon travel is opposite to the direction toward the light. Phase factors
    // include pi because radiance here is relative to a white Lambertian surface.
    float cosine = dot(-sunDirection, ray.towardCamera);
    float rayleighPhase = 0.1875 * (1.0 + cosine * cosine);
    vec3 g2 = aerosolAsymmetry * aerosolAsymmetry;
    vec3 miePhase = 0.25 * (1.0 - g2)
      / pow(1.0 + g2 - 2.0 * aerosolAsymmetry * cosine, vec3(1.5));

    for (int index = 0; index < int(viewSteps); index++) {
      float z = front - (float(index) + 0.5) * stepSize;
      vec3 point = ray.closestPoint + z * ray.towardCamera;
      vec3 segment = densities(point) * stepSize;
      vec3 gasExtinction = extinction(segment);
      float deckDepth = gasGiant ? deckDensity(point) * stepSize : 0.0;
      vec3 transmission = result.transmission * exp(-(gasExtinction + deckDepth) * 0.5);
      float visibleSun = sunVisibility(point);
      if (visibleSun > 0.0) {
        vec3 phaseWeighted = rayleighPhase * molecularCoefficient * segment.x
          + miePhase * aerosolScattering * segment.y;
        vec3 direct = sunTransmission(point) * visibleSun * sunlight;
        result.light += transmission * direct * phaseWeighted;
        if (deckDepth > 0.0002) {
          vec3 color = pow(texture2D(terrain, terrainUv(normalize(viewToBody * point))).rgb, vec3(2.2));
          float coverage = 1.0 - exp(-deckDepth);
          result.light += result.transmission * exp(-gasExtinction * 0.5) * coverage * color * (0.012 + direct);
        }
      }
      float airglowHeight = (length(point) - 1.0 - emissionLayer.x) / emissionLayer.y;
      result.light += transmission * exp(-airglowHeight * airglowHeight) * emission * stepSize;
      result.transmission *= exp(-gasExtinction - deckDepth);
      if (max(result.transmission.r, max(result.transmission.g, result.transmission.b)) < 0.0001) break;
    }
  }

  #if ATMOSPHERE_LAYERS > 0
    void traceLayer(ViewRay ray, float depth, int layer, inout AtmosphereSample result) {
      vec3 point = ray.closestPoint + depth * ray.towardCamera;
      vec3 normal = normalize(point);
      vec2 uv = terrainUv(normalize(viewToBody * normal));
      // Sample between the first and last texel centers of this layer's mask.
      uv.y = (float(layer) + (uv.y * (layerTextureHeight - 1.0) + 0.5) / layerTextureHeight)
        / float(ATMOSPHERE_LAYERS);
      float mask = texture2D(atmosphereMask, uv).r;
      if (mask <= 0.0) return;
      vec3 parameters = layerParameters[layer];
      vec3 color = layerColors[layer];
      float slant = 1.0 / max(0.3, abs(dot(normal, ray.towardCamera)));
      if (parameters.y == 0.0) {
        float opacity = 1.0 - pow(1.0 - mask * parameters.z, slant);
        float light = max(0.0, dot(normal, sunDirection));
        vec3 illumination = sunlight * sunTransmission(point) * light;
        result.light += result.transmission * color * opacity * (0.005 + illumination);
        result.transmission *= 1.0 - opacity;
      } else {
        float night = 1.0 - smoothstep(-0.25, 0.3, dot(normal, sunDirection));
        result.light += result.transmission * color * (mask * parameters.z * slant * mix(0.16, 1.0, night));
      }
    }
  #endif

  AtmosphereSample traceAtmosphere(ViewRay ray, float back) {
    float front = sqrt(max(0.0, atmosphereRadius * atmosphereRadius - ray.radialSquared));
    float totalLength = max(0.00001, front - back);
    float cursor = front;
    AtmosphereSample result = AtmosphereSample(vec3(0.0), vec3(1.0));

    #if ATMOSPHERE_LAYERS > 0
      // Visit the near side from outside in, then the far side from inside out.
      for (int event = 0; event < ATMOSPHERE_LAYERS * 2; event++) {
        bool nearSide = event < ATMOSPHERE_LAYERS;
        int layer = nearSide ? event : ATMOSPHERE_LAYERS * 2 - 1 - event;
        float radius = layerParameters[layer].x;
        float squaredDepth = radius * radius - ray.radialSquared;
        if (squaredDepth <= 0.0) continue;
        float depth = sqrt(squaredDepth) * (nearSide ? 1.0 : -1.0);
        if (depth < back) break;
        traceGas(ray, cursor, depth, totalLength, result);
        traceLayer(ray, depth, layer, result);
        cursor = depth;
      }
    #endif
    traceGas(ray, cursor, back, totalLength, result);
    return result;
  }

  vec3 displayColor(vec3 radiance) {
    radiance *= exposure;
    float peak = max(radiance.r, max(radiance.g, radiance.b));
    // Compress overexposed highlights while keeping the spectral color ratios.
    if (peak > 0.65) {
      float mapped = 0.65 + 0.34 * (1.0 - exp(-(peak - 0.65) / 0.34));
      radiance *= mapped / peak;
    }
    return mix(radiance * 12.92, 1.055 * pow(max(radiance, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055,
      step(vec3(0.0031308), radiance));
  }
`;

export const surfaceShader = /* glsl */ `
  ${optics}
  uniform bool rockyRelief;
  uniform bool captureStellarCoverage;
  varying vec3 localPoint;

  vec3 surfaceNormal(vec3 point, float elevation) {
    vec3 normal = normalize(point);
    if (!rockyRelief) return normal;
    vec3 dx = dFdx(point);
    vec3 dy = dFdy(point);
    vec3 u = cross(dy, normal);
    vec3 v = cross(normal, dx);
    float determinant = dot(dx, u);
    if (abs(determinant) < 1e-9) return normal;
    vec3 slope = (dFdx(elevation) * u + dFdy(elevation) * v) / determinant;
    return normalize(normal - slope * 0.055);
  }

  void main() {
    ViewRay ray = viewRay();
    vec3 point = (viewPoint - centerInView) / bodyRadius;
    vec4 texel = texture2D(terrain, terrainUv(normalize(localPoint)));
    vec3 albedo = pow(texel.rgb, vec3(2.2));
    float direct = max(0.0, dot(surfaceNormal(point, texel.a), sunDirection));
    float horizon = rockyRelief ? sunVisibility(normalize(point)) : 1.0;
    vec3 transmitted = atmosphereRadius > 1.0 && direct > 0.0 ? sunTransmission(point) : vec3(1.0);
    vec3 surface = albedo * (0.008 + direct * horizon * sunlight * transmitted);
    if (atmosphereRadius > 1.0) {
      AtmosphereSample atmosphere = traceAtmosphere(ray, dot(point, ray.towardCamera));
      surface = surface * atmosphere.transmission + atmosphere.light;
    }
    gl_FragColor = vec4(displayColor(surface), captureStellarCoverage ? 0.0 : 1.0);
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
    vec3 color = displayColor(atmosphere.light);
    float extinctionAlpha = 1.0 - dot(atmosphere.transmission, vec3(0.2126, 0.7152, 0.0722));
    float coverage = gasGiant ? 1.0 : smoothstep(1.0 - 0.75 * edge, 1.0, radial);
    // Add scattered light while attenuating the background only by optical extinction.
    gl_FragColor = vec4(color * coverage, extinctionAlpha * coverage);
  }
`;
