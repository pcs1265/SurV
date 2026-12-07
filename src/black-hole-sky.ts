import {
  BufferGeometry, Camera, Float32BufferAttribute, HalfFloatType, Matrix3, Matrix4, Mesh, NearestFilter, PerspectiveCamera, RepeatWrapping,
  Scene, ShaderMaterial, Vector2, WebGLRenderer, WebGLRenderTarget,
} from 'three';
import { galaxyFocalLength } from './galaxy-camera';
import { navigationFov } from './map-motion';
import type { Vec3 } from './space-scene';
import { sampleLensedStars, samplePackedRadiance, type createLensedStarCatalog } from './lensed-star-catalog';

const screenVertex = /* glsl */ `
  varying vec2 screenPoint;
  void main() {
    screenPoint = position.xy;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

export const sampleBlackHoleSky = /* glsl */ `
  uniform sampler2D skyMap;
  uniform float skyGain;
  uniform float pointGain;
  uniform bool packedSky;
  ${sampleLensedStars}
  ${samplePackedRadiance}
  const float pi = 3.14159265359;

  vec3 skyLight(vec3 direction) {
    float longitude = atan(direction.z, direction.x);
    float latitude = asin(clamp(direction.y, -1.0, 1.0));
    vec2 uv = vec2(0.5 + longitude / (2.0 * pi), 0.5 + latitude / pi);
    vec3 diffuse = packedSky ? samplePackedSky(skyMap, uv, true) : texture2D(skyMap, uv).rgb;
    return diffuse * skyGain + lensedStarLight(direction) * pointGain;
  }
`;

export function createBlackHoleSky(
  renderer: WebGLRenderer, scene: Scene, radianceScale: { value: number }, drawPanorama: (position: Vec3) => void,
  lensedStars: ReturnType<typeof createLensedStarCatalog>, skyGain: { value: number }, pointGain: { value: number },
) {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute([-1,-1,0,3,-1,0,-1,3,0], 3));
  const halfFloat = renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float');
  const texture = new WebGLRenderTarget(1, 1, {
    depthBuffer: false, wrapS: RepeatWrapping,
    ...(halfFloat ? { type: HalfFloatType } : { minFilter: NearestFilter, magFilter: NearestFilter }),
  });
  const packedSky = { value: !halfFloat };
  const viewportSize = new Vector2();
  const maxSkyWidth = Math.min(window.matchMedia('(pointer: coarse)').matches ? 2048 : 3072,
    renderer.capabilities.maxTextureSize);
  const projectionToView = new Matrix4();
  const viewToSky = new Matrix3();
  const perspective = { value: true };
  const backgroundMaterial = new ShaderMaterial({
    uniforms: { ...lensedStars.uniforms, skyGain, pointGain, packedSky, skyMap: { value: texture.texture }, projectionToView: { value: projectionToView }, viewToSky: { value: viewToSky }, perspective, radianceScale },
    vertexShader: screenVertex,
    fragmentShader: /* glsl */ `
      ${sampleBlackHoleSky}
      uniform mat4 projectionToView;
      uniform mat3 viewToSky;
      uniform bool perspective;
      uniform float radianceScale;
      varying vec2 screenPoint;

      void main() {
        vec3 ray = perspective ? normalize((projectionToView * vec4(screenPoint, 0.0, 1.0)).xyz) : vec3(0.0, 0.0, -1.0);
        gl_FragColor = vec4(skyLight(viewToSky * ray) * radianceScale, 0.0);
      }
    `,
    depthTest: false,
    depthWrite: false,
  });
  const background = new Mesh(geometry, backgroundMaterial);
  background.frustumCulled = false;
  background.visible = false;
  scene.add(background);

  let bakedAt: Vec3 | undefined;

  return {
    texture: texture.texture,
    starUniforms: { ...lensedStars.uniforms, skyGain, pointGain, packedSky },
    viewToSky,
    prepareShaders(camera: Camera) {
      const visible = background.visible;
      background.visible = true;
      try { return renderer.compileAsync(background, camera, scene); }
      finally { background.visible = visible; }
    },
    update(camera: Camera, position: Vec3, constrained: boolean) {
      // Match the normal view's angular pixel size near its center. Quantize the
      // capture size so a small resize doesn't force a fresh all-sky render.
      const focal = galaxyFocalLength(renderer.getSize(viewportSize).y, navigationFov);
      lensedStars.prepare(position, focal, renderer.getPixelRatio());
      const limit = constrained ? Math.min(maxSkyWidth, 1536) : maxSkyWidth;
      const width = Math.min(limit, Math.max(2048, 512 * Math.ceil(2 * Math.PI * focal / 512)));
      if (!bakedAt || position.some((value, i) => value !== bakedAt![i]) || texture.width !== width) {
        texture.setSize(width, width / 2);
        const previousTarget = renderer.getRenderTarget();
        const face = renderer.getActiveCubeFace(), level = renderer.getActiveMipmapLevel();
        renderer.setRenderTarget(texture);
        try {
          drawPanorama(position);
        } finally {
          renderer.setRenderTarget(previousTarget, face, level);
        }
        bakedAt = [position[0], position[1], position[2]];
      }
      background.visible = true;
      perspective.value = camera instanceof PerspectiveCamera;
      projectionToView.copy(camera.projectionMatrixInverse);
      viewToSky.setFromMatrix4(camera.matrixWorld);
    },
    dispose() {
      background.removeFromParent();
      backgroundMaterial.dispose();
      geometry.dispose();
      texture.dispose();
    },
  };
}
