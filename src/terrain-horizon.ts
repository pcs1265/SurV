import { CubeTexture, LinearFilter, Mesh, OrthographicCamera, PlaneGeometry, Scene, ShaderMaterial, WebGLCubeRenderTarget, WebGLRenderer } from 'three';
import { terrainRelief } from './terrain';

const directions = 8;
const angleMin = -.25, angleMax = 1.57079632679;
const azimuthStep = 2 * Math.PI / directions;

const horizonCoordinates = /* glsl */ `
  const float horizonAzimuthStep = ${azimuthStep};
  const float horizonAngleMin = ${angleMin};
  const float horizonAngleMax = ${angleMax};
  vec3 horizonEast(vec3 n) {
    vec3 east = cross(vec3(0.0, 1.0, 0.0), n);
    return dot(east, east) > 1e-8 ? normalize(east) : vec3(1.0, 0.0, 0.0);
  }
`;

export const terrainHorizonLookup = /* glsl */ `
  ${horizonCoordinates}
  uniform samplerCube terrainHorizonA;
  uniform samplerCube terrainHorizonB;
  uniform bool terrainHorizonReady;

  float horizonBin(vec4 a, vec4 b, int index) {
    if (index < 4) return a[index];
    return b[index - 4];
  }

  float horizonVisibility(vec3 n, vec3 light, float solarRadius) {
    float elevation = asin(clamp(dot(n, light), -1.0, 1.0));
    vec3 east = horizonEast(n);
    vec3 north = cross(n, east);
    float azimuth = atan(dot(light, north), dot(light, east));
    float bin = mod(azimuth / horizonAzimuthStep + 8.0, 8.0);
    int index = int(floor(bin));
    vec4 a = textureLod(terrainHorizonA, n, 0.0);
    vec4 b = textureLod(terrainHorizonB, n, 0.0);
    float encoded = mix(horizonBin(a, b, index), horizonBin(a, b, (index + 1) % 8), fract(bin));
    float horizon = mix(horizonAngleMin, horizonAngleMax, encoded);
    // A fixed angular softening approximates the original bias-dependent
    // penumbra. The stellar angular radius still contributes dynamically.
    float softness = .035 + solarRadius;
    return smoothstep(horizon - softness, horizon + softness, elevation);
  }
`;

export function createTerrainHorizonBaker(renderer: WebGLRenderer) {
  const uniforms = {
    sourceTerrain: { value: null as CubeTexture | null },
    face: { value: 0 },
    firstDirection: { value: 0 },
    sourceLod: { value: 0 },
  };
  const geometry = new PlaneGeometry(2, 2);
  const camera = new OrthographicCamera();
  const scene = new Scene();
  const material = new ShaderMaterial({
    uniforms, depthTest: false, depthWrite: false, toneMapped: false,
    vertexShader: /* glsl */ `
      varying vec2 facePoint;
      void main() {
        facePoint = position.xy;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      ${horizonCoordinates}
      uniform samplerCube sourceTerrain;
      uniform int face;
      uniform int firstDirection;
      uniform float sourceLod;
      varying vec2 facePoint;
      const float heightScale = ${terrainRelief.heightScale};

      vec3 faceDirection(vec2 p) {
        if (face == 0) return vec3(1.0, -p.y, -p.x);
        if (face == 1) return vec3(-1.0, -p.y, p.x);
        if (face == 2) return vec3(p.x, 1.0, p.y);
        if (face == 3) return vec3(p.x, -1.0, -p.y);
        if (face == 4) return vec3(p.x, -p.y, 1.0);
        return vec3(-p.x, -p.y, -1.0);
      }

      float horizonAlong(vec3 n, vec3 tangent, float radius) {
        float horizon = horizonAngleMin;
        for (int step = 0; step < ${terrainRelief.shadowSteps}; step++) {
          float index = float(step);
          float distance = ${terrainRelief.shadowStart} + ${terrainRelief.shadowStepScale} * index * index;
          vec3 samplePoint = radius * n + distance * tangent;
          vec3 direction = normalize(samplePoint);
          float blockerRadius = 1.0 + heightScale * textureLod(sourceTerrain, direction, sourceLod).a;
          vec3 blocker = blockerRadius * direction - radius * n;
          float elevation = atan(dot(blocker, n) - ${terrainRelief.shadowBias}, max(1e-6, dot(blocker, tangent)));
          horizon = max(horizon, elevation);
        }
        return clamp((horizon - horizonAngleMin) / (horizonAngleMax - horizonAngleMin), 0.0, 1.0);
      }

      void main() {
        vec3 n = normalize(faceDirection(facePoint));
        vec3 east = horizonEast(n);
        vec3 north = cross(n, east);
        float radius = 1.0 + heightScale * textureLod(sourceTerrain, n, sourceLod).a;
        vec4 result;
        for (int channel = 0; channel < 4; channel++) {
          float azimuth = float(firstDirection + channel) * horizonAzimuthStep;
          result[channel] = horizonAlong(n, cos(azimuth) * east + sin(azimuth) * north, radius);
        }
        gl_FragColor = result;
      }
    `,
  });
  const quad = new Mesh(geometry, material);
  quad.frustumCulled = false;
  scene.add(quad);

  return {
    prepareShaders() { return renderer.compileAsync(scene, camera); },
    create(source: CubeTexture, sourceSize: number, maximumSize = 192) {
      const size = Math.min(maximumSize, sourceSize, renderer.capabilities.maxCubemapSize);
      const makeTarget = () => new WebGLCubeRenderTarget(size, {
        depthBuffer: false, stencilBuffer: false, minFilter: LinearFilter,
        magFilter: LinearFilter, generateMipmaps: false,
      });
      const a = makeTarget(), b = makeTarget();
      let nextFace = 0;
      return {
        a: a.texture, b: b.texture, size,
        get ready() { return nextFace === 12; },
        bakeNextFace() {
          if (nextFace === 12) return;
          uniforms.sourceTerrain.value = source;
          // Keep native relief detail when finding blockers. The result is
          // spatially filtered by the lower resolution horizon map.
          uniforms.sourceLod.value = 0;
          uniforms.face.value = nextFace % 6;
          uniforms.firstDirection.value = nextFace < 6 ? 0 : 4;
          const previous = renderer.getRenderTarget();
          const face = renderer.getActiveCubeFace();
          const level = renderer.getActiveMipmapLevel();
          try {
            renderer.setRenderTarget(nextFace < 6 ? a : b, uniforms.face.value);
            renderer.render(scene, camera);
          } finally {
            renderer.setRenderTarget(previous, face, level);
          }
          nextFace++;
        },
        dispose() { a.dispose(); b.dispose(); },
      };
    },
    dispose() {
      uniforms.sourceTerrain.value = null;
      geometry.dispose();
      material.dispose();
    },
  };
}
