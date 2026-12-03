import { HalfFloatType, LinearFilter, Mesh, OrthographicCamera, PlaneGeometry, Scene, ShaderMaterial, Vector2, Vector3, WebGLRenderer, WebGLRenderTarget } from 'three';

const branchWidth = 128;
const width = branchWidth * 2;
const height = 96;

// For a spherical atmosphere the optical column depends only on the
// squared impact parameter and the distance along the ray from its tangent.
// Separate the surface-intersecting and grazing branches to resolve the limb.
const columnCoordinates = /* glsl */ `
  const vec2 viewColumnSize = vec2(${width}.0, ${height}.0);
  const float viewColumnBranch = ${branchWidth}.0;

  vec2 viewColumnBounds(float b2) {
    return sqrt(max(vec2(0.0), vec2(1.0, atmosphereRadius * atmosphereRadius) - b2));
  }

  float viewColumnImpact(float index) {
    float t = mod(index, viewColumnBranch) / (viewColumnBranch - 1.0);
    return index < viewColumnBranch
      ? 1.0 - (1.0 - t) * (1.0 - t)
      : 1.0 + (atmosphereRadius * atmosphereRadius - 1.0) * t * t;
  }
`;

export const atmosphereColumnLookup = /* glsl */ `
  uniform highp sampler2D viewColumnMap;
  uniform bool viewColumnReady;
  ${columnCoordinates}

  // The impact coordinate and both depth bounds are invariant along a ray.
  // Pack the normalized X, lower bound, and inverse depth span.
  vec3 viewColumnRay(float b2) {
    float limit = max(1e-8, atmosphereRadius * atmosphereRadius - 1.0);
    float branch = b2 < 1.0 ? 0.0 : viewColumnBranch;
    float t = b2 < 1.0 ? 1.0 - sqrt(max(0.0, 1.0 - b2))
      : sqrt(clamp((b2 - 1.0) / limit, 0.0, 1.0));
    vec2 bounds = viewColumnBounds(b2);
    return vec3((branch + t * (viewColumnBranch - 1.0) + 0.5) / viewColumnSize.x,
      bounds.x, 1.0 / max(1e-6, bounds.y - bounds.x));
  }

  vec4 viewColumnAt(vec3 columnRay, float z) {
    float y = sqrt(clamp((abs(z) - columnRay.y) * columnRay.z, 0.0, 1.0));
    vec2 uv = vec2(columnRay.x, (y * (viewColumnSize.y - 1.0) + 0.5) / viewColumnSize.y);
    vec4 normalized = textureLod(viewColumnMap, uv, 0.0);
    return normalized * vec4(scaleHeights, emissionLayer.y);
  }
`;

export function createAtmosphereColumnBaker(renderer: WebGLRenderer) {
  const supported = (renderer.extensions.has('EXT_color_buffer_float')
    || renderer.extensions.has('EXT_color_buffer_half_float'))
    && renderer.capabilities.maxTextureSize >= width;
  const uniforms = {
    atmosphereRadius: { value: 1 },
    scaleHeights: { value: new Vector3(1, 1, 1) },
    emissionLayer: { value: new Vector2(0, 1) },
  };
  const geometry = new PlaneGeometry(2, 2);
  const camera = new OrthographicCamera();
  const scene = new Scene();
  const material = new ShaderMaterial({
    uniforms, depthTest: false, depthWrite: false, toneMapped: false,
    vertexShader: /* glsl */ `
      void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }
    `,
    fragmentShader: /* glsl */ `
      uniform float atmosphereRadius;
      uniform vec3 scaleHeights;
      uniform vec2 emissionLayer;
      ${columnCoordinates}
      void main() {
        vec2 cell = floor(gl_FragCoord.xy);
        float b2 = viewColumnImpact(cell.x);
        vec2 bounds = viewColumnBounds(b2);
        float t = cell.y / (viewColumnSize.y - 1.0);
        float z = mix(bounds.x, bounds.y, t * t);
        vec4 column = vec4(0.0);
        vec4 normalization = max(vec4(scaleHeights, emissionLayer.y), vec4(1e-6));
        for (int i = 0; i < 32; i++) {
          float a = float(i) / 32.0;
          float b = float(i + 1) / 32.0;
          float lo = mix(z, bounds.y, a * a);
          float hi = mix(z, bounds.y, b * b);
          float mid = 0.5 * (lo + hi);
          float altitude = max(0.0, sqrt(b2 + mid * mid) - 1.0);
          vec3 gas = exp(-altitude / normalization.xyz);
          float airglow = (altitude - emissionLayer.x) / normalization.w;
          column += vec4(gas, exp(-airglow * airglow)) * (hi - lo);
        }
        gl_FragColor = column / normalization;
      }
    `,
  });
  const quad = new Mesh(geometry, material);
  quad.frustumCulled = false;
  scene.add(quad);
  return {
    supported,
    prepareShaders() { return supported ? renderer.compileAsync(scene, camera) : Promise.resolve(); },
    create() {
      return new WebGLRenderTarget(width, height, {
        type: HalfFloatType, depthBuffer: false, stencilBuffer: false,
        minFilter: LinearFilter, magFilter: LinearFilter, generateMipmaps: false,
      });
    },
    bake(target: WebGLRenderTarget, optics: typeof uniforms) {
      uniforms.atmosphereRadius.value = optics.atmosphereRadius.value;
      uniforms.scaleHeights.value.copy(optics.scaleHeights.value);
      uniforms.emissionLayer.value.copy(optics.emissionLayer.value);
      const previous = renderer.getRenderTarget();
      const face = renderer.getActiveCubeFace();
      const level = renderer.getActiveMipmapLevel();
      try {
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
      } finally {
        renderer.setRenderTarget(previous, face, level);
      }
    },
    dispose() { geometry.dispose(); material.dispose(); },
  };
}
