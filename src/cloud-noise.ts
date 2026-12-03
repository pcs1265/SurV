import { Mesh, NearestFilter, OrthographicCamera, PlaneGeometry, Scene, ShaderMaterial, type Texture, WebGLRenderer, WebGLRenderTarget } from 'three';

// One table entry stores four XY corners of the original scalar lattice hash.
// A second entry, 113 keys later, supplies the next Z plane.
const width = 1024, height = 512;
const firstKey = -65536;
const lastKey = firstKey + width * height - 1;

const latticeHash = /* glsl */ `
  vec4 cloudCornerHash(float key) {
    return fract(sin(key + vec4(0.0, 1.0, 57.0, 58.0)) * 4375.53);
  }
`;

export const cloudNoiseLookup = /* glsl */ `
  ${latticeHash}
  uniform sampler2D cloudNoiseMap;
  uniform bool cloudNoiseReady;
  vec4 cloudCorners(float key) {
    if (cloudNoiseReady && key >= ${firstKey.toFixed(1)} && key <= ${lastKey.toFixed(1)}) {
      float index = key - (${firstKey.toFixed(1)});
      vec2 cell = vec2(mod(index, ${width.toFixed(1)}), floor(index / ${width.toFixed(1)}));
      return textureLod(cloudNoiseMap, (cell + 0.5) / vec2(${width.toFixed(1)}, ${height.toFixed(1)}), 0.0);
    }
    // Keep the original hash for unusually high layer indices or before baking.
    return cloudCornerHash(key);
  }

  float cloudNoise(vec3 p) {
    vec3 cell = floor(p);
    vec3 t = smoothstep(vec3(0.0), vec3(1.0), fract(p));
    float key = dot(cell, vec3(1.0, 57.0, 113.0));
    vec4 values = mix(cloudCorners(key), cloudCorners(key + 113.0), t.z);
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
        vec2 cell = floor(gl_FragCoord.xy);
        float key = ${firstKey.toFixed(1)} + cell.x + ${width.toFixed(1)} * cell.y;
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
        depthBuffer: false, stencilBuffer: false, minFilter: NearestFilter,
        magFilter: NearestFilter, generateMipmaps: false,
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
