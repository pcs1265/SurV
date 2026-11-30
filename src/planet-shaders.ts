export const sun = [-.68, .48, Math.sqrt(1 - .68 ** 2 - .48 ** 2)] as const;
export const atmosphereRadius = 1.14;

export const vertexShader = /* glsl */ `
  varying vec3 vLocal;
  varying vec3 vNormal;
  varying vec2 vView;

  void main() {
    vLocal = position;
    vNormal = normalize(mat3(modelMatrix) * normal);
    vec4 viewPosition = modelViewMatrix * vec4(position, 1.0);
    vView = viewPosition.xy;
    gl_Position = projectionMatrix * viewPosition;
  }
`;

const surfaceCoordinates = /* glsl */ `
  uniform sampler2D terrain;
  uniform vec3 sun;
  varying vec3 vLocal;
  varying vec3 vNormal;

  vec2 terrainUv(vec3 direction) {
    return vec2(atan(direction.x, direction.z) / 6.2831853,
      asin(clamp(-direction.y, -1.0, 1.0)) / 3.14159265 + 0.5);
  }
`;

export const surfaceShader = /* glsl */ `
  ${surfaceCoordinates}

  void main() {
    vec3 albedo = texture2D(terrain, terrainUv(normalize(vLocal))).rgb;
    float daylight = max(0.0, dot(normalize(vNormal), sun));
    float twilight = pow(1.0 - clamp(daylight / 0.45, 0.0, 1.0), 2.0)
      * clamp(daylight / 0.1, 0.0, 1.0);
    vec3 light = (0.075 + 1.02 * pow(daylight, 0.83))
      * (1.0 + twilight * vec3(0.14, -0.23, -0.53));
    gl_FragColor = vec4(albedo * light, 1.0);
  }
`;

export const cloudShader = /* glsl */ `
  ${surfaceCoordinates}

  void main() {
    float coverage = texture2D(terrain, terrainUv(normalize(vLocal))).a;
    float daylight = max(0.0, dot(normalize(vNormal), sun));
    vec3 color = vec3(0.90, 0.95, 0.98) * (0.09 + 0.95 * daylight);
    gl_FragColor = vec4(color, coverage);
  }
`;

export const atmosphereShader = /* glsl */ `
  uniform vec3 sun;
  uniform vec3 pigment;
  uniform float molecular;
  uniform float aerosol;
  uniform float radius;
  varying vec2 vView;

  float density(float altitude) {
    return exp(-max(0.0, altitude) / 0.035);
  }

  float solarColumn(float r2, float towardSun) {
    float distance = sqrt(max(0.0, radius * radius - r2 + towardSun * towardSun)) - towardSun;
    float stepSize = distance / 4.0;
    float column = 0.0;
    for (int index = 0; index < 4; index++) {
      float t = (float(index) + 0.5) * stepSize;
      column += density(sqrt(max(0.0, r2 + t * (2.0 * towardSun + t))) - 1.0);
    }
    return column * stepSize;
  }

  void main() {
    vec2 xy = vView;
    float r2 = dot(xy, xy);
    float front = sqrt(max(0.0, radius * radius - r2));
    float edge = max(fwidth(r2), 0.0001);
    float surfaceCoverage = 1.0 - smoothstep(1.0 - edge, 1.0 + edge, r2);
    float back = mix(-front, sqrt(max(0.0, 1.0 - r2)), surfaceCoverage);
    float stepSize = (front - back) / 16.0;
    float column = 0.0;
    vec3 rays = vec3(0.0);
    float haze = 0.0;
    float twilight = 0.0;
    float airglow = 0.0;
    float rayleighPhase = 0.75 * (1.0 + sun.z * sun.z);
    float miePhase = 0.64 / pow(1.36 - 1.2 * sun.z, 1.5);

    for (int index = 0; index < 16; index++) {
      float z = front - (float(index) + 0.5) * stepSize;
      vec3 point = vec3(xy, z);
      float sampleR2 = dot(point, point);
      float altitude = sqrt(sampleR2) - 1.0;
      float rayDensity = density(altitude) * stepSize;
      float towardSun = dot(point, sun);
      float clearance = sampleR2 - towardSun * towardSun - 1.0;
      float exposure = towardSun >= 0.0 ? 1.0 : smoothstep(-0.022, 0.022, clearance);
      float viewTransmission = exp(-1.6 * (column + rayDensity * 0.5));
      if (exposure > 0.0) {
        float directColumn = solarColumn(sampleR2, towardSun);
        float transmission = exposure * viewTransmission;
        float longPath = smoothstep(0.08, 0.25, directColumn);
        vec3 sunlight = exp(-mix(vec3(0.9, 2.0, 4.2), vec3(1.1, 4.5, 9.5), longPath) * directColumn);
        rays += rayDensity * transmission * rayleighPhase * sunlight;
        haze += exp(-max(0.0, altitude) / 0.021 - 1.5 * directColumn)
          * stepSize * transmission * miePhase * (1.0 - 0.65 * longPath);
        twilight += rayDensity * transmission * longPath * sunlight.r;
      }
      // An upper-atmosphere airglow layer remains visible inside the planet's shadow.
      float emissionHeight = (altitude - 0.047) / 0.023;
      airglow += exp(-emissionHeight * emissionHeight) * stepSize
        * viewTransmission * (1.0 - 0.82 * exposure);
      column += rayDensity;
    }

    vec3 glow = rays * molecular * pigment * 0.90 + haze * aerosol
      * mix(pigment, vec3(1.0, 0.925, 0.824), 0.36);
    glow += twilight * (1.05 * molecular + 0.85 * aerosol)
      * mix(vec3(1.0, 0.33, 0.09), pigment, 0.12);
    glow += airglow * (0.17 + 0.042 * molecular)
      * mix(pigment, vec3(0.10, 0.32, 0.70), 0.65);
    float brightest = max(glow.r, max(glow.g, glow.b));
    float extinction = surfaceCoverage * (1.0 - exp(-(molecular * 0.57 + aerosol * 0.32) * column));
    float alpha = clamp(max(extinction, brightest / 0.92), 0.0, 0.94);
    gl_FragColor = vec4(glow / max(alpha, 0.0001), alpha);
  }
`;
