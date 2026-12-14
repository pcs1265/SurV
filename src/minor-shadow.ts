import { BackSide, type DataTexture, DepthTexture, Matrix3, Mesh, MeshBasicMaterial, OrthographicCamera, RedFormat,
  Scene, Vector3, WebGLRenderTarget, type BufferGeometry, type WebGLRenderer } from 'three';
import { createShadowTiles, minorOcclusionShader } from './minor-occlusion';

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

export function createMinorShadow(geometry: BufferGeometry, tree: DataTexture) {
  let tiles: ReturnType<typeof createShadowTiles> | undefined;
  const tileMap = { value: null as DataTexture | null };
  const scene = new Scene();
  // The nucleus is closed. A ray to a light-facing triangle can only
  // encounter a back face first when another part of the rock blocks it.
  // Storing exits avoids comparing each triangle with its own front depth.
  const material = new MeshBasicMaterial({ colorWrite: false, side: BackSide });
  scene.add(new Mesh(geometry, material));
  const camera = new OrthographicCamera(-extent, extent, extent, -extent, extent, 3 * extent);
  const views = Array.from({ length: diskSamples }, () => new Matrix3());
  const map = { value: null as DepthTexture | null };
  // Angular sine, tiles per axis and mean axial component of the disk rays.
  const disk = { value: new Vector3() };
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
    tiles?.texture.dispose();
    material.dispose();
  }

  function update(renderer: WebGLRenderer, direction: Vector3, sine: number, diameter: number) {
    const resolution = diameter > 600 ? 1024 : diameter > 180 ? 512 : 256;
    const limit = renderer.capabilities.maxTextureSize;
    // Collapse an unresolved stellar disk only below half a pixel or depth texel.
    const samples = sine * Math.min(resolution, diameter) < .5 ? 1 : diskSamples;
    // Narrow disks share a central depth view for the broad phase.
    // All disk directions still participate in the edge intersection test.
    const side = samples === 1 || sine * resolution < 2.5 ? 1 : 3;
    const size = Math.min(samples === 1 ? 2 * resolution : resolution, Math.floor(limit / side));
    const width = side * size;
    if (atlas?.width !== width) {
      atlas?.dispose();
      atlas = new WebGLRenderTarget(width, width, {
        format: RedFormat, depthTexture: new DepthTexture(width, width),
      });
      map.value = atlas.depthTexture;
    } else if (count.value === samples && disk.value.y === side) {
      // Bound motion from the last bake (not the last frame), in both
      // screen and shadow pixels. The disk basis changes near the poles.
      const sameBasis = (Math.abs(lastDirection.y) < .95) === (Math.abs(direction.y) < .95);
      const shift = lastDirection.distanceTo(direction) + Math.abs(sine - lastSine);
      if (sameBasis && shift * Math.max(size, diameter) < .125) return;
    }
    const previous = renderer.getRenderTarget();
    const face = renderer.getActiveCubeFace(), level = renderer.getActiveMipmapLevel();
    const autoClear = renderer.autoClear;
    count.value = 0;
    try {
      renderer.autoClear = false;
      renderer.setRenderTarget(atlas);
      renderer.clearDepth();
      const rays = diskDirections(direction, sine, samples);
      const axial = rays.reduce((sum, ray) => sum + direction.dot(ray), 0) / samples;
      disk.value.set(samples === 1 ? 0 : sine, side, axial);
      for (const [i, ray] of rays.entries()) {
        camera.position.copy(ray).multiplyScalar(2 * extent);
        camera.up.set(0, 1, 0);
        if (Math.abs(ray.y) > .95) camera.up.set(1, 0, 0);
        camera.lookAt(0, 0, 0);
        if (i < side * side) {
          atlas.viewport.set(i % side * size, Math.floor(i / side) * size, size, size);
          renderer.setRenderTarget(atlas);
          renderer.render(scene, camera);
        } else {
          camera.updateMatrixWorld();
        }
        views[i].setFromMatrix4(camera.matrixWorldInverse);
      }
      tiles ??= createShadowTiles(tree);
      tiles.update(views[0], disk.value.x);
      tileMap.value = tiles.texture;
      count.value = rays.length;
      lastDirection.copy(direction);
      lastSine = sine;
    } finally {
      renderer.autoClear = autoClear;
      renderer.setRenderTarget(previous, face, level);
    }
  }
  return { update, reset, dispose, views, map, count, disk, tileMap };
}

export const minorShadowShader = /* glsl */ `
  uniform mat3 lightViews[${2 * diskSamples}];
  ${minorOcclusionShader}
  uniform vec3 diskA, diskB;
  uniform int countA, countB;
  uniform highp sampler2D depthA, depthB;

  float visibility(sampler2D atlas, vec3 point, vec3 face, int index, int side) {
    int size = textureSize(atlas, 0).x / side;
    vec3 uvz = .5 + point * vec3(1., 1., -1.) / ${2 * extent};
    vec2 p = uvz.xy * float(size) - .5;
    ivec2 texel = ivec2(floor(p)) + ivec2(index % side, index / side) * size;
    // Compare against the triangle plane at each texel center. A fixed
    // normal offset would detach shadows on steep, grazing slopes.
    vec2 gradient = face.xy / (max(face.z, .001) * float(size));
    vec2 f = fract(p);
    float base = uvz.z - dot(gradient, f);
    vec4 receiver = base + vec4(0., gradient.x, gradient.y, gradient.x + gradient.y);
    vec4 depths = vec4(texelFetch(atlas, texel, 0).r,
                       texelFetch(atlas, texel + ivec2(1, 0), 0).r,
                       texelFetch(atlas, texel + ivec2(0, 1), 0).r,
                       texelFetch(atlas, texel + ivec2(1, 1), 0).r);
    bvec4 clear = greaterThanEqual(depths, receiver - .000015);
    // Uniform neighborhoods need no geometry query. Mixed neighborhoods
    // are resolved at the actual receiver, independently for each disk ray.
    return all(clear) ? 1. : any(clear) ? -1. : 0.;
  }

  float directLight(sampler2D atlas, int offset, int count, vec3 face, vec3 micro) {
    if (count == 0) return 0.;
    vec3 disk = offset == 0 ? diskA : diskB;
    float spread = disk.x;
    mat3 center = lightViews[offset];
    vec3 plane = center * face;
    float cosine = (center * micro).z;
    if (min(plane.z, cosine) <= -spread) return 0.;
    int side = int(disk.y);
    float centerVisibility = -1.;
    if (side == 1 && plane.z > spread) {
      centerVisibility = visibility(atlas, center * local, plane, 0, side);
      if (centerVisibility == 0.) return 0.;
      if (centerVisibility == 1. && min(plane.z, cosine) >= spread)
        return cosine * disk.z;
    }
    int mask = 0;
    float sum = 0.;
    for (int i = 0; i < count; i++) {
      mat3 view = lightViews[offset + i];
      float incidence = (view * micro).z;
      if ((view * face).z <= 0. || incidence <= 0.) continue;
      float visible = centerVisibility;
      if (side != 1) visible = visibility(atlas, view * local, view * face, i, side);
      if (visible < 0.) mask |= 1 << i;
      else sum += incidence * visible;
    }
    if (mask != 0) {
      int clear = visibleRays(local, offset, count, spread, mask);
      for (int i = 0; i < count; i++) {
        if ((clear & (1 << i)) != 0) sum += (lightViews[offset+i] * micro).z;
      }
    }
    return sum / float(count);
  }
`;
