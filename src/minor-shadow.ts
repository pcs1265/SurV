import { BackSide, DepthTexture, Matrix3, Mesh, MeshBasicMaterial, OrthographicCamera, RedFormat,
  Scene, Vector3, WebGLRenderTarget, type BufferGeometry, type WebGLRenderer } from 'three';
import { minorOcclusionShader } from './minor-occlusion';

// Orthographic views in body radii avoid losing depth precision to the
// much larger orbital coordinates. Leave a border for the filter taps.
const extent = 1.02;
export const diskSamples = 9;

export function diskDirections(center: Vector3, angularSine: number, count: number) {
  const axis = Math.abs(center.y) < .95 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0);
  const x = axis.cross(center).normalize();
  const y = new Vector3().crossVectors(center, x);
  // Equal projected area per sample, with opposite pairs to preserve
  // symmetry and the center ray covering the innermost disk.
  return Array.from({ length: count }, (_, i) => {
    if (!i) return center.clone();
    const pair = Math.floor((i - 1) / 2);
    const r = angularSine * Math.sqrt((2 * pair + 2) / count);
    const angle = pair * Math.PI * .38196601125 + (i % 2) * Math.PI;
    return center.clone().multiplyScalar(Math.sqrt(1 - r*r))
      .addScaledVector(x, r * Math.cos(angle)).addScaledVector(y, r * Math.sin(angle));
  });
}

export function createMinorShadow(geometry: BufferGeometry) {
  const scene = new Scene();
  // The nucleus is closed. A ray to a light-facing triangle can only
  // encounter a back face first when another part of the rock blocks it.
  // Storing exits avoids comparing each triangle with its own front depth.
  const material = new MeshBasicMaterial({ colorWrite: false, side: BackSide });
  scene.add(new Mesh(geometry, material));
  const camera = new OrthographicCamera(-extent, extent, extent, -extent, extent, 3 * extent);
  const views = Array.from({ length: diskSamples }, () => new Matrix3());
  const map = { value: null as DepthTexture | null };
  const count = { value: 0 };
  let atlas: WebGLRenderTarget | undefined;
  let lastSine = NaN;
  const lastDirection = new Vector3();

  function reset() {
    atlas?.dispose();
    atlas = undefined;
    map.value = null;
    count.value = 0;
  }

  function dispose() {
    reset();
    material.dispose();
  }

  function update(renderer: WebGLRenderer, direction: Vector3, sine: number, diameter: number) {
    const resolution = diameter > 600 ? 1024 : diameter > 180 ? 512 : 256;
    const limit = renderer.capabilities.maxTextureSize;
    // Collapse an unresolved stellar disk only below half a pixel or depth texel.
    const side = sine * Math.min(resolution, diameter) < .5 ? 1 : 3;
    // A single view lacks the spatial averaging of the disk rays.
    const size = Math.min(side === 1 ? 2 * resolution : resolution, Math.floor(limit / side));
    const width = side * size;
    if (atlas?.width !== width) {
      atlas?.dispose();
      atlas = new WebGLRenderTarget(width, width, {
        format: RedFormat, depthTexture: new DepthTexture(width, width),
      });
      map.value = atlas.depthTexture;
    } else if (count.value > 0 && lastDirection.equals(direction) && lastSine === sine) {
      return;
    }
    const previous = renderer.getRenderTarget();
    const face = renderer.getActiveCubeFace(), level = renderer.getActiveMipmapLevel();
    const autoClear = renderer.autoClear;
    count.value = 0;
    try {
      renderer.autoClear = false;
      renderer.setRenderTarget(atlas);
      renderer.clearDepth();
      const rays = diskDirections(direction, sine, side * side);
      for (const [i, ray] of rays.entries()) {
        camera.position.copy(ray).multiplyScalar(2 * extent);
        camera.up.set(0, 1, 0);
        if (Math.abs(ray.y) > .95) camera.up.set(1, 0, 0);
        camera.lookAt(0, 0, 0);
        atlas.viewport.set(i % side * size, Math.floor(i / side) * size, size, size);
        renderer.setRenderTarget(atlas);
        renderer.render(scene, camera);
        views[i].setFromMatrix4(camera.matrixWorldInverse);
      }
      count.value = rays.length;
      lastDirection.copy(direction);
      lastSine = sine;
    } finally {
      renderer.autoClear = autoClear;
      renderer.setRenderTarget(previous, face, level);
    }
  }
  return { update, reset, dispose, views, map, count };
}

export const minorShadowShader = /* glsl */ `
  ${minorOcclusionShader}
  uniform mat3 lightViews[${2 * diskSamples}];
  uniform int countA, countB;
  uniform highp sampler2D depthA, depthB;

  float visibility(sampler2D atlas, vec3 point, vec3 face, int index, int count) {
    int side = count == 1 ? 1 : 3;
    int size = textureSize(atlas, 0).x / side;
    vec3 uvz = .5 + point * vec3(1., 1., -1.) / ${2 * extent};
    vec2 p = uvz.xy * float(size) - .5;
    ivec2 texel = ivec2(floor(p)) + ivec2(index % side, index / side) * size;
    // Compare against the triangle plane at each texel center. A fixed
    // normal offset would detach shadows on steep, grazing slopes.
    vec2 gradient = face.xy / (max(face.z, .001) * float(size));
    vec2 f = fract(p);
    float clear = 0.;
    for (int i = 0; i < 4; i++) {
      ivec2 tap = ivec2(i % 2, i / 2);
      vec2 delta = vec2(tap) - f;
      float receiver = uvz.z + dot(gradient, delta);
      float depth = texelFetch(atlas, texel + tap, 0).r;
      clear += step(receiver - .000015, depth);
    }
    // Uniform neighborhoods need no geometry query. Mixed neighborhoods
    // are resolved at the actual receiver, independently for each disk ray.
    return clear == 0. ? 0. : clear == 4. ? 1. : -1.;
  }

  float directLight(sampler2D atlas, int offset, int count, vec3 face, vec3 micro) {
    float sum = 0.;
    for (int i = 0; i < count; i++) {
      mat3 view = lightViews[offset + i];
      vec3 plane = view * face;
      float incidence = (view * micro).z;
      if (plane.z <= 0. || incidence <= 0.) continue;
      float visible = visibility(atlas, view * local, plane, i, count);
      if (visible < 0.) visible = rayVisibility(local, transpose(view)[2]);
      sum += incidence * visible;
    }
    return sum / float(max(count, 1));
  }
`;
