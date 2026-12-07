import { Mesh, LinearFilter, OrthographicCamera, PlaneGeometry, Scene, ShaderMaterial, type Texture, WebGLRenderer, WebGLRenderTarget } from 'three';

// Store four XY corners per texel as before, but make key + 113 the
// next row. The duplicated boundary row allows hardware Z interpolation
// even at tile boundaries, without replicating the whole lattice.
const keyCount = 1024 * 512;
const stride = 113;
const tileRows = 928;
const tiles = Math.ceil(keyCount / (stride * tileRows));
const width = stride * tiles, height = tileRows + 1;
const firstKey = -65536;
const lastKey = firstKey + keyCount - 1;

const latticeHash = /* glsl */ `
  vec4 cloudCornerHash(float key) {
    return fract(sin(key + vec4(0.0, 1.0, 57.0, 58.0)) * 4375.53);
  }
`;

export const cloudNoiseLookup = /* glsl */ `
  ${latticeHash}
  uniform highp sampler2D cloudNoiseMap;
  uniform bool cloudNoiseReady;
  const vec2 cloudNoiseSize = vec2(${width.toFixed(1)}, ${height.toFixed(1)});

  vec2 cloudNoiseCell(float key) {
    int index = int(key) - (${firstKey});
    int row = index / ${stride};
    int tile = row / ${tileRows};
    return vec2(float(tile * ${stride} + index % ${stride}), float(row % ${tileRows}));
  }

  vec4 cloudCorners(float key) {
    if (cloudNoiseReady && key >= ${firstKey.toFixed(1)} && key <= ${lastKey.toFixed(1)}) {
      return textureLod(cloudNoiseMap, (cloudNoiseCell(key) + 0.5) / cloudNoiseSize, 0.0);
    }
    // Keep the original hash for unusually high layer indices or before baking.
    return cloudCornerHash(key);
  }

  float cloudNoise(vec3 p) {
    vec3 cell = floor(p);
    vec3 t = smoothstep(vec3(0.0), vec3(1.0), fract(p));
    float key = dot(cell, vec3(1.0, 57.0, 113.0));
    vec4 values;
    if (cloudNoiseReady && key >= ${firstKey.toFixed(1)} && key <= ${(lastKey-stride).toFixed(1)}) {
      // One linearly filtered read blends exactly the same two Z planes.
      vec2 uv = (cloudNoiseCell(key) + vec2(0.5, 0.5 + t.z)) / cloudNoiseSize;
      values = textureLod(cloudNoiseMap, uv, 0.0);
    } else {
      values = mix(cloudCorners(key), cloudCorners(key + ${stride.toFixed(1)}), t.z);
    }
    return mix(mix(values.x, values.y, t.x), mix(values.z, values.w, t.x), t.y);
  }
`;

export function createCloudNoiseTable(renderer: WebGLRenderer) {
  const map = { value: null as Texture | null };
  const ready = { value: false };
  let target: WebGLRenderTarget | undefined;
  const geometry = new PlaneGeometry(2, 2);
  const scene = new Scene();
  const camera = new OrthographicCamera();
  const material = new ShaderMaterial({
    depthTest: false, depthWrite: false, toneMapped: false,
    vertexShader: /* glsl */ `
      void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }
    `,
    fragmentShader: /* glsl */ `
      ${latticeHash}
      void main() {
        ivec2 cell = ivec2(gl_FragCoord.xy);
        int tile = cell.x / ${stride};
        float key = float(${firstKey} + (tile * ${tileRows} + cell.y) * ${stride} + cell.x % ${stride});
        gl_FragColor = cloudCornerHash(key);
      }
    `,
  });
  const quad = new Mesh(geometry, material);
  quad.frustumCulled = false;
  scene.add(quad);

  return {
    map, ready,
    bake() {
      if (ready.value || renderer.capabilities.maxTextureSize < width) return;
      target ??= new WebGLRenderTarget(width, height, {
        depthBuffer: false, stencilBuffer: false, minFilter: LinearFilter,
        magFilter: LinearFilter, generateMipmaps: false,
      });
      const previous = renderer.getRenderTarget();
      const face = renderer.getActiveCubeFace();
      const level = renderer.getActiveMipmapLevel();
      try {
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
      } finally {
        renderer.setRenderTarget(previous, face, level);
      }
      map.value = target.texture;
      ready.value = true;
    },
    releaseGraphics() {
      target?.dispose();
      target = undefined;
      map.value = null;
      ready.value = false;
      geometry.dispose();
      material.dispose();
    },
  };
}
