import { Camera, CubeTexture, LinearFilter, LinearMipmapLinearFilter, Matrix3, Matrix4, Mesh, OrthographicCamera, PerspectiveCamera, PlaneGeometry, Quaternion, RGFormat, Scene, ShaderMaterial, Vector3, Vector4, WebGLCubeRenderTarget, WebGLRenderer, type PixelFormat } from 'three';
import type { SceneLight } from './space-scene';
import { createSpinTransform } from './render-rotation';

const skyDistance = 40;
const diskOverscan = 2;

const surfacePattern = /* glsl */ `
  vec3 cellHash(vec3 cell) {
    vec3 h = fract(cell * vec3(0.1031, 0.1030, 0.0973));
    h += dot(h, h.yxz + 33.33);
    return fract((h.xxy + h.yzz) * h.zyx);
  }

  float surfaceVariation(vec3 point) {
    vec3 cell = floor(point);
    vec3 t = smoothstep(vec3(0.0), vec3(1.0), fract(point));
    float lower = mix(
      mix(cellHash(cell).x, cellHash(cell + vec3(1, 0, 0)).x, t.x),
      mix(cellHash(cell + vec3(0, 1, 0)).x, cellHash(cell + vec3(1, 1, 0)).x, t.x), t.y);
    float upper = mix(
      mix(cellHash(cell + vec3(0, 0, 1)).x, cellHash(cell + vec3(1, 0, 1)).x, t.x),
      mix(cellHash(cell + vec3(0, 1, 1)).x, cellHash(cell + vec3(1, 1, 1)).x, t.x), t.y);
    return mix(lower, upper, t.z) - 0.5;
  }

  float granulation(vec3 point) {
    vec3 cell = floor(point);
    vec3 local = fract(point);
    vec3 randomCenter = cellHash(cell);
    vec3 centerOffset = mix(vec3(0.12), vec3(0.88), randomCenter) - local;
    float nearest = dot(centerOffset, centerOffset);
    float second = 4.0;
    float cellTone = randomCenter.z;
    for (int z = -1; z <= 1; z++) {
      for (int y = -1; y <= 1; y++) {
        for (int x = -1; x <= 1; x++) {
          vec3 neighbor = vec3(float(x), float(y), float(z));
          if (x == 0 && y == 0 && z == 0) continue;
          vec3 boxDistance = max(abs(neighbor + 0.5 - local) - 0.38, vec3(0.0));
          if (dot(boxDistance, boxDistance) > second) continue;
          vec3 random = cellHash(cell + neighbor);
          vec3 offset = neighbor + mix(vec3(0.12), vec3(0.88), random) - local;
          float distanceSquared = dot(offset, offset);
          if (distanceSquared < nearest) cellTone = random.z;
          second = min(second, max(nearest, distanceSquared));
          nearest = min(nearest, distanceSquared);
        }
      }
    }
    // Dark lanes form where two randomly placed granules are equally close.
    float interior = smoothstep(0.015, 0.28, second - nearest);
    return mix(-0.85, mix(0.16, 0.65, cellTone), interior);
  }
  float photospherePattern(vec3 body) {
    return granulation(body * 32.0 + vec3(11.4, 23.1, 7.6))
      + 0.72 * surfaceVariation(body * 9.0 + vec3(7.6, 3.0, 16.1));
  }
`;

// Both stellar disks use the same static pattern in body coordinates. Bake one
// face per submitted frame, keeping procedural shading until the map is ready.
export function createStellarSurfaceMap(renderer: WebGLRenderer, maxSize = 1024, format: PixelFormat = RGFormat) {
  const map = { value: null as CubeTexture | null };
  const ready = { value: false };
  let target: WebGLCubeRenderTarget | undefined;
  let nextFace = 0;
  const face = { value: 0 };
  const camera = new OrthographicCamera();
  const scene = new Scene();
  const geometry = new PlaneGeometry(2, 2);
  const material = new ShaderMaterial({
    uniforms: { face }, depthTest: false, depthWrite: false, toneMapped: false,
    vertexShader: /* glsl */ `
      varying vec2 uvInFace;
      void main() {
        uvInFace = position.xy;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      ${surfacePattern}
      uniform int face;
      varying vec2 uvInFace;

      // OpenGL cube-map face coordinates, matching samplerCube on a render target.
      vec3 faceDirection(vec2 p) {
        if (face == 0) return vec3(1.0, -p.y, -p.x);
        if (face == 1) return vec3(-1.0, -p.y, p.x);
        if (face == 2) return vec3(p.x, 1.0, p.y);
        if (face == 3) return vec3(p.x, -1.0, -p.y);
        if (face == 4) return vec3(p.x, -p.y, 1.0);
        return vec3(-p.x, -p.y, -1.0);
      }

      void main() {
        float contrast = photospherePattern(normalize(faceDirection(uvInFace)));
        // Encode signed contrast in two UNORM8 channels. Linear decoding
        // preserves interpolated values without requiring float render targets.
        float code = floor(clamp((contrast + 1.25) / 2.5, 0.0, 1.0) * 65535.0 + 0.5);
        gl_FragColor = vec4(floor(code / 256.0), mod(code, 256.0), 0.0, 255.0) / 255.0;
      }
    `,
  });
  const quad = new Mesh(geometry, material);
  quad.frustumCulled = false;
  scene.add(quad);

  function releaseGraphics() {
    target?.dispose();
    target = undefined;
    map.value = null;
    ready.value = false;
    nextFace = 0;
    geometry.dispose();
    material.dispose();
  }

  return {
    map, ready, releaseGraphics,
    bakeNextFace(constrained: boolean) {
      if (ready.value) return false;
      if (!target) {
        const size = Math.min(constrained ? 512 : 1024, maxSize, renderer.capabilities.maxCubemapSize);
        target = new WebGLCubeRenderTarget(size, {
          // Only the two packed contrast bytes are sampled. RG8 is core
          // WebGL2 color-renderable and preserves the same UNORM precision.
          format, depthBuffer: false, stencilBuffer: false,
          minFilter: LinearMipmapLinearFilter, magFilter: LinearFilter,
          generateMipmaps: false,
        });
      }
      const previous = renderer.getRenderTarget();
      const previousFace = renderer.getActiveCubeFace();
      const previousLevel = renderer.getActiveMipmapLevel();
      face.value = nextFace;
      // As with CubeCamera, generate mipmaps only after writing the final face.
      target.texture.generateMipmaps = nextFace === 5;
      try {
        renderer.setRenderTarget(target, nextFace);
        renderer.render(scene, camera);
      } finally {
        renderer.setRenderTarget(previous, previousFace, previousLevel);
      }
      nextFace++;
      if (nextFace === 6) {
        map.value = target.texture;
        ready.value = true;
      }
      return !ready.value;
    },
  };
}

export function createEmissiveStar(
  world: Scene, sky: Scene, radianceScale: { value: number },
  surfaceMap: ReturnType<typeof createStellarSurfaceMap>, stellarGain: { value: number },
) {
  const geometry = new PlaneGeometry(2, 2);
  const emission = new Vector3();
  const diskToStar = new Matrix3();
  const spinTransform = createSpinTransform();
  const orientation = new Quaternion();
  const matrix = new Matrix4();
  const material = new ShaderMaterial({
    uniforms: {
      emission: { value: emission }, diskToStar: { value: diskToStar }, radianceScale,
      limbDarkening: { value: .45 }, surfaceContrast: { value: 0 },
      surfaceMap: surfaceMap.map, surfaceMapReady: surfaceMap.ready,
    },
    vertexShader: /* glsl */ `
      varying vec2 diskPoint;
      void main() {
        diskPoint = position.xy;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 emission;
      uniform float radianceScale;
      uniform mat3 diskToStar;
      uniform float limbDarkening;
      uniform float surfaceContrast;
      uniform samplerCube surfaceMap;
      uniform bool surfaceMapReady;
      varying vec2 diskPoint;
      ${surfacePattern}

      void main() {
        vec2 point = diskPoint * ${diskOverscan.toFixed(1)};
        float radius = length(point);
        float edge = max(fwidth(radius) * 0.72, 0.0001);
        float disk = 1.0 - smoothstep(1.0 - edge, 1.0 + edge, radius);
        float cosine = sqrt(max(0.0, 1.0 - radius * radius));
        float textureContrast = 0.0;
        // The uniform branch keeps derivatives valid and avoids body-space
        // transforms/derivatives for stars with no surface contrast.
        if (surfaceContrast > 0.0) {
          vec3 body = diskToStar * vec3(point, cosine);
          vec3 dx = dFdx(body), dy = dFdy(body);
          float footprint = 32.0 * max(length(dx), length(dy));
          float detail = 1.0 - smoothstep(0.36, 0.9, footprint);
          if (radius < 1.0 && detail > 0.0) {
            float contrast;
            if (surfaceMapReady) {
              vec2 encoded = textureGrad(surfaceMap, body, dx, dy).rg;
              contrast = dot(encoded, vec2(65280.0, 255.0)) * (2.5 / 65535.0) - 1.25;
            } else {
              contrast = photospherePattern(body);
            }
            textureContrast = contrast * surfaceContrast * detail;
          }
        }
        // Fully transparent fragments have no effect on the HDR destination
        // (normal blending, no depth writes). Keep the entire smooth limb.
        if (disk <= 0.0) discard;
        float brightness = (1.0 - limbDarkening * (1.0 - cosine)) * (1.0 + textureContrast);
        vec3 captured = emission * brightness * radianceScale;
        // A bright star entering a dark-adapted view can temporarily exceed
        // RGBA16F range. Preserve its hue rather than writing infinity.
        captured *= min(1.0, 16000.0 / max(1.0, max(captured.r, max(captured.g, captured.b))));
        gl_FragColor = vec4(captured, disk);
      }
    `,
    transparent: true,
    depthWrite: false,
  });
  const disk = new Mesh(geometry, material);
  const position = new Vector3();
  const offset = new Vector3();
  const viewPosition = new Vector3();
  const skyOrigin = new Vector3();
  const screenBounds = new Vector4();

  function releaseGraphics() {
    geometry.dispose();
    material.dispose();
  }

  return {
    emission,
    releaseGraphics,
    mesh: disk,
    update(light: SceneLight | undefined, camera: Camera, skyCamera: PerspectiveCamera, elapsedHours: number) {
      disk.visible = Boolean(light && light.radius > 0 && light.irradiance > 0);
      if (!light || !disk.visible) return;
      position.set(...light.position);
      offset.subVectors(position, camera.position);
      const distance = offset.length();
      if (distance <= light.radius) {
        disk.visible = false;
        return;
      }

      // The same sphere's angular radius sets the disk size in either pass.
      const angularScale = light.radius / Math.sqrt(distance * distance - light.radius * light.radius);
      const depth = -viewPosition.copy(position).applyMatrix4(camera.matrixWorldInverse).z;
      const inWorld = camera instanceof PerspectiveCamera && depth >= camera.near && depth <= camera.far;
      const scene = inWorld ? world : sky;
      if (disk.parent !== scene) scene.add(disk);
      // Sky disks share the same sphere, so draw nearer stars after farther ones.
      disk.renderOrder = inWorld ? 0 : 1 + 1 / (1 + distance);
      disk.position.copy(inWorld ? position : offset.setLength(skyDistance));
      disk.scale.setScalar(angularScale * (inWorld ? distance : skyDistance) * diskOverscan);
      disk.lookAt(inWorld ? camera.position : skyOrigin);
      const photosphere = light.photosphere;
      material.uniforms.limbDarkening.value = photosphere?.limbDarkening ?? .45;
      material.uniforms.surfaceContrast.value = photosphere?.surfaceContrast ?? 0;
      if (photosphere) {
        orientation.copy(spinTransform(photosphere.spin, elapsedHours)).invert().multiply(disk.quaternion);
        diskToStar.setFromMatrix4(matrix.makeRotationFromQuaternion(orientation));
      }

      // Surface radiance stays constant with distance. Angular size controls total image energy.
      const radiance = stellarGain.value * 0.24 * light.irradiance / (light.radius * light.radius);
      emission.set(...light.color).clampScalar(0, Infinity).multiplyScalar(radiance);

      const displayCamera = inWorld ? camera : skyCamera;
      viewPosition.copy(disk.position).applyMatrix4(displayCamera.matrixWorldInverse);
      if (viewPosition.z >= 0) return;
      const projection = displayCamera.projectionMatrix;
      const scale = disk.scale.x / -viewPosition.z;
      const radiusX = projection.elements[0] * scale;
      const radiusY = projection.elements[5] * scale;
      viewPosition.applyMatrix4(projection);
      if (Math.abs(viewPosition.x) >= 1 + radiusX || Math.abs(viewPosition.y) >= 1 + radiusY) return;
      return screenBounds.set((viewPosition.x + 1) / 2, (viewPosition.y + 1) / 2, radiusX / 2, radiusY / 2);
    },
    dispose() {
      disk.removeFromParent();
      releaseGraphics();
    },
  };
}
