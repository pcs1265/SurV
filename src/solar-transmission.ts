import { HalfFloatType, Mesh, OrthographicCamera, PlaneGeometry, Scene, ShaderMaterial, Vector3, WebGLRenderer, WebGLRenderTarget } from 'three';

const width = 256, height = 128;

// Shared by the gas-deck mask and radiative transfer. The pressure reference
// radius has unit optical depth; five scale heights below it is opaque.
export const gasDeckGeometry = /* glsl */ `
  float cloudDeckScaleHeight() { return max(1e-6, scaleHeights.x); }
  float opaqueDeckRadius() { return max(0.5, 1.0 - 5.0 * cloudDeckScaleHeight()); }
`;

export const solarOptics = /* glsl */ `
  uniform float atmosphereRadius;
  #ifdef PLANET_GAS_GIANT
    const bool gasGiant = PLANET_GAS_GIANT == 1;
  #else
    uniform bool gasGiant;
  #endif
  uniform vec3 scaleHeights;
  uniform vec3 molecularCoefficient;
  uniform vec3 aerosolExtinction;
  uniform vec3 absorptionCoefficient;
  ${gasDeckGeometry}
  const vec2 solarTableSize = vec2(${width}.0, ${height}.0);

  vec3 densities(float radius) {
    return exp(-max(0.0, radius - 1.0) / scaleHeights);
  }

  vec3 extinction(vec3 column) {
    return column.x * molecularCoefficient + column.y * aerosolExtinction + column.z * absorptionCoefficient;
  }

  float deckDensity(float radius) {
    float height = cloudDeckScaleHeight();
    return exp(clamp((1.0 - radius) / height, -20.0, 5.0)) / height;
  }

  bool blockedByDeck(float radiusSquared, float alongSun) {
    return gasGiant && alongSun < 0.0 && radiusSquared - alongSun * alongSun < opaqueDeckRadius() * opaqueDeckRadius();
  }

  float minimumLookupRadius() {
    return gasGiant ? opaqueDeckRadius() : 1.0;
  }

  vec3 integrateSolarTransmission(float radiusSquared, float alongSun) {
    if (blockedByDeck(radiusSquared, alongSun)) return vec3(0.0);
    // For a partially visible stellar disk, use the tangent ray rather than
    // integrating a fictitious column through solid ground.
    if (!gasGiant) alongSun = max(alongSun, -sqrt(max(0.0, radiusSquared - 1.0)));
    float impactSquared = max(0.0, radiusSquared - alongSun * alongSun);
    float distance = max(0.0, sqrt(max(0.0, atmosphereRadius * atmosphereRadius - impactSquared)) - alongSun);
    float tangent = clamp(-alongSun, 0.0, distance);
    float outside = distance - tangent;
    vec3 column = vec3(0.0);
    float deckColumn = 0.0;
    const float lightSteps = 32.0;
    for (int index = 0; index < 32; index++) {
      float u = (float(index) + 0.5) / lightSteps;
      // Integrate along the ray using the conserved impact parameter.
      float right = alongSun + tangent + outside * u * u;
      float rightRadius = sqrt(impactSquared + right * right);
      vec3 sampleColumn = densities(rightRadius) * outside;
      float sampleDeck = gasGiant ? deckDensity(rightRadius) * outside : 0.0;
      if (tangent > 0.0) {
        float left = alongSun + tangent * (1.0 - u * u);
        float leftRadius = sqrt(impactSquared + left * left);
        sampleColumn += densities(leftRadius) * tangent;
        if (gasGiant) sampleDeck += deckDensity(leftRadius) * tangent;
      }
      column += sampleColumn * (2.0 * u);
      deckColumn += sampleDeck * (2.0 * u);
    }
    return exp(-(extinction(column) + vec3(deckColumn)) / lightSteps);
  }
`;

export function createSolarTransmissionTarget(renderer: WebGLRenderer) {
  const halfFloat = renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float');
  return new WebGLRenderTarget(width, height, { depthBuffer: false, ...(halfFloat ? { type: HalfFloatType } : {}) });
}

export function createSolarTransmissionBaker(renderer: WebGLRenderer) {
  const uniforms = {
    atmosphereRadius: { value: 1 },
    gasGiant: { value: false },
    scaleHeights: { value: new Vector3() },
    molecularCoefficient: { value: new Vector3() },
    aerosolExtinction: { value: new Vector3() },
    absorptionCoefficient: { value: new Vector3() },
  };
  const camera = new OrthographicCamera();
  const scene = new Scene();
  const geometry = new PlaneGeometry(2, 2);
  const material = new ShaderMaterial({
    uniforms, depthTest: false, depthWrite: false, toneMapped: false,
    vertexShader: /* glsl */ `
      void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }
    `,
    fragmentShader: /* glsl */ `
      ${solarOptics}
      void main() {
        vec2 uv = (gl_FragCoord.xy - 0.5) / (solarTableSize - 1.0);
        float radius = mix(minimumLookupRadius(), atmosphereRadius, uv.y * uv.y);
        float angle = 2.0 * uv.x - 1.0;
        float alongSun = radius * angle * abs(angle);
        gl_FragColor = vec4(integrateSolarTransmission(radius * radius, alongSun), 1.0);
      }
    `,
  });
  const quad = new Mesh(geometry, material);
  quad.frustumCulled = false;
  scene.add(quad);
  return {
    prepareShaders() {
      return renderer.compileAsync(scene, camera);
    },
    bake(target: WebGLRenderTarget, optics: typeof uniforms) {
      for (const property of Object.keys(uniforms) as (keyof typeof uniforms)[]) {
        Object.assign(uniforms[property], optics[property]);
      }
      const previous = renderer.getRenderTarget();
      renderer.setRenderTarget(target);
      try {
        renderer.render(scene, camera);
      } finally {
        renderer.setRenderTarget(previous);
      }
    },
    dispose() {
      geometry.dispose();
      material.dispose();
    },
  };
}
