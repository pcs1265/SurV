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

  float sunVisibility(vec3 point) {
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
    const int lightSteps = 8;
    for (int index = 0; index < lightSteps; index++) {
      // Cluster solar samples toward the tangent point when the path grazes the surface.
      float u = (float(index) + 0.5) / float(lightSteps);
      float right = tangent + (distance - tangent) * u * u;
      vec3 sampleColumn = densities(point + right * sunDirection) * (distance - tangent);
      if (tangent > 0.0) {
        float left = tangent * (1.0 - u * u);
        sampleColumn += densities(point + left * sunDirection) * tangent;
      }
      column += sampleColumn * (2.0 * u);
    }
    return exp(-extinction(column * (1.0 / float(lightSteps))));
  }

  struct AtmosphereSample {
    vec3 light;
    vec3 transmission;
  };

  AtmosphereSample traceAtmosphere(ViewRay ray, float back) {
    float front = sqrt(max(0.0, atmosphereRadius * atmosphereRadius - ray.radialSquared));
    const int viewSteps = 18;
    float stepSize = max(0.0, front - back) / float(viewSteps);
    vec3 column = vec3(0.0);
    vec3 scatter = vec3(0.0);
    vec3 emitted = vec3(0.0);

    // Photon travel is opposite to the direction toward the light. Phase factors
    // include pi because radiance here is relative to a white Lambertian surface.
    float cosine = dot(-sunDirection, ray.towardCamera);
    float rayleighPhase = 0.1875 * (1.0 + cosine * cosine);
    vec3 g2 = aerosolAsymmetry * aerosolAsymmetry;
    vec3 miePhase = 0.25 * (1.0 - g2)
      / pow(1.0 + g2 - 2.0 * aerosolAsymmetry * cosine, vec3(1.5));

    for (int index = 0; index < viewSteps; index++) {
      float z = front - (float(index) + 0.5) * stepSize;
      vec3 point = ray.closestPoint + z * ray.towardCamera;
      vec3 density = densities(point);
      vec3 segment = density * stepSize;
      vec3 transmission = exp(-extinction(column + segment * 0.5));
      float visibleSun = sunVisibility(point);
      if (visibleSun > 0.0) {
        vec3 phaseWeighted = rayleighPhase * molecularCoefficient * segment.x
          + miePhase * aerosolScattering * segment.y;
        scatter += transmission * sunTransmission(point) * visibleSun * phaseWeighted;
      }
      float altitude = length(point) - 1.0;
      float airglowHeight = (altitude - emissionLayer.x) / emissionLayer.y;
      emitted += transmission * exp(-airglowHeight * airglowHeight) * emission * stepSize;
      column += segment;
    }
    return AtmosphereSample(scatter * sunlight + emitted, exp(-extinction(column)));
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
  uniform sampler2D terrain;
  uniform mat3 viewToBody;
  uniform float cloudAltitude;
  uniform float mapFill;
  uniform bool captureStellarCoverage;
  varying vec3 localPoint;

  vec2 terrainUv(vec3 direction) {
    return vec2(atan(direction.x, direction.z) / 6.2831853,
      asin(clamp(-direction.y, -1.0, 1.0)) / 3.14159265 + 0.5);
  }

  vec3 diffuse(vec3 color, vec3 point) {
    float direct = max(0.0, dot(normalize(point), sunDirection));
    vec3 transmitted = atmosphereRadius > 1.0 && direct > 0.0 ? sunTransmission(point) : vec3(1.0);
    vec3 towardCamera = perspective ? normalize(-viewPoint) : vec3(0.0, 0.0, 1.0);
    float fill = mapFill * (0.22 + 0.78 * max(0.0, dot(normalize(point), towardCamera)));
    return color * (0.008 + fill + direct * sunlight * transmitted);
  }

  void main() {
    ViewRay ray = viewRay();
    vec3 point = (viewPoint - centerInView) / bodyRadius;
    vec3 albedo = pow(texture2D(terrain, terrainUv(normalize(localPoint))).rgb, vec3(2.2));
    vec3 surface = diffuse(albedo, point);
    if (cloudAltitude > 0.0) {
      float cloudRadius = 1.0 + cloudAltitude;
      float cloudDepth = sqrt(max(0.0, cloudRadius * cloudRadius - ray.radialSquared));
      vec3 cloudPoint = ray.closestPoint + cloudDepth * ray.towardCamera;
      vec3 cloudNormal = normalize(viewToBody * cloudPoint);
      float coverage = texture2D(terrain, terrainUv(cloudNormal)).a;
      surface = mix(surface, diffuse(vec3(0.79, 0.87, 0.95), cloudPoint), coverage);
    }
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
    if (radial < 1.0 - 0.75 * edge) discard;

    float back = -sqrt(max(0.0, atmosphereRadius * atmosphereRadius - ray.radialSquared));
    AtmosphereSample atmosphere = traceAtmosphere(ray, back);
    vec3 color = displayColor(atmosphere.light);
    float extinctionAlpha = 1.0 - dot(atmosphere.transmission, vec3(0.2126, 0.7152, 0.0722));
    float coverage = smoothstep(1.0 - 0.75 * edge, 1.0, radial);
    // Add scattered light while attenuating the background only by optical extinction.
    gl_FragColor = vec4(color * coverage, extinctionAlpha * coverage);
  }
`;
