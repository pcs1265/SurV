import {
  BufferGeometry, CustomBlending, Data3DTexture, Float32BufferAttribute, HalfFloatType, LinearFilter, Matrix3, Matrix4, Mesh,
  OneFactor, PerspectiveCamera, PlaneGeometry, Points, RedFormat, Scene, ShaderMaterial, SrcAlphaFactor,
  Uint16BufferAttribute, Vector2, Vector3, WebGLRenderer, WebGLRenderTarget, ZeroFactor,
} from 'three';
import type { GalaxyFrame } from './galaxy-camera';
import { galacticMedium } from './galaxy-medium';
import { catalogStars, formationDensity, formationGrid, solarReference } from './galactic-structure';
import { distantStars, dust } from './galaxy-visuals';
import type { Vec3 } from './space-scene';

const pi = '3.141592653589793';
export const systemGalaxyVolumeBrightness = .5;

export function createGalaxyLayer(renderer: WebGLRenderer, radianceScale: { value: number }) {
  const camera = new PerspectiveCamera(48, 1, .000002, 850000);
  const scene = new Scene();
  const volumeScene = new Scene();
  const target = new Vector3();
  const origin = { value: new Vector3() };
  const originLow = { value: new Vector3() };
  const galaxyToView = { value: new Matrix3() };
  const projectionToView = { value: new Matrix4() };
  const viewToGalaxy = { value: new Matrix3() };
  const pixelRatio = { value: 1 };
  const pointClipMargin = { value: new Vector2() };
  const extinctionSteps = { value: 6 };
  const volumeSteps = { value: 12 };
  const panorama = { value: false };
  const volumeBrightness = { value: 1 };
  const grid = formationGrid;
  const formationTexture = new Data3DTexture(formationDensity(), grid.width, grid.height, grid.depth);
  formationTexture.format = RedFormat;
  formationTexture.minFilter = LinearFilter;
  formationTexture.magFilter = LinearFilter;
  formationTexture.needsUpdate = true;
  const medium = {
    formationRegions: { value: formationTexture },
    formationSpan: { value: new Vector3(...grid.span) },
  };
  const reference = { value: new Vector3(...solarReference) };
  const positions: number[] = [];
  const styles: number[] = [];
  for (const star of distantStars) {
    positions.push(...star.position);
    styles.push(star.size, star.tone, 0);
  }
  for (const star of dust) {
    positions.push(...star.position);
    styles.push(star.size, star.tone, star.central ? 2 : 1);
  }
  for (const star of catalogStars) {
    positions.push(...star.position);
    styles.push(star.magnitude, star.temperature, 3);
  }
  const pointsGeometry = new BufferGeometry();
  pointsGeometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  pointsGeometry.setAttribute('positionLow', new Float32BufferAttribute(positions.map(value => value - Math.fround(value)), 3));
  pointsGeometry.setAttribute('style', new Float32BufferAttribute(styles, 3));
  const pointCount = positions.length / 3;
  const allPoints = Uint16Array.from({ length: pointCount }, (_, index) => index);
  const pointIndex = new Uint16BufferAttribute(allPoints.slice(), 1);
  pointsGeometry.setIndex(pointIndex);
  const sparsePoints = new Map<number, Uint16Array>([[1, allPoints]]);
  let pointStride = 1;

  function setPointDetail(quality: number) {
    const stride = quality >= .71 ? 1 : quality >= .50 ? 2 : quality >= .29 ? 4 : quality >= .20 ? 8 : 16;
    extinctionSteps.value = quality >= .71 ? 6 : quality >= .35 ? 4 : 2;
    if (stride === pointStride) return;
    pointStride = stride;
    let subset = sparsePoints.get(stride);
    if (!subset) {
      const indices: number[] = [];
      const dustEnd = distantStars.length + dust.length;
      for (let i = 0; i < dustEnd; i++) {
        // The interleaved arms share four deterministic offsets. Sample across all arms.
        if (i % (stride + 1) === 0) indices.push(i);
      }
      for (let i = dustEnd; i < pointCount; i++) indices.push(i);
      subset = Uint16Array.from(indices);
      sparsePoints.set(stride, subset);
    }
    pointIndex.array.set(subset);
    pointIndex.addUpdateRange(0, subset.length);
    pointIndex.needsUpdate = true;
    pointsGeometry.setDrawRange(0, subset.length);
  }
  const pointsMaterial = new ShaderMaterial({
    uniforms: {
      ...medium, origin, originLow, galaxyToView, pixelRatio, pointClipMargin, extinctionSteps, panorama, radianceScale, reference,
    },
    depthTest: false,
    depthWrite: false,
    transparent: true,
    blending: CustomBlending,
    blendSrc: SrcAlphaFactor,
    blendDst: OneFactor,
    blendSrcAlpha: ZeroFactor,
    blendDstAlpha: OneFactor,
    vertexShader: /* glsl */ `
      attribute vec3 style;
      attribute vec3 positionLow;
      uniform vec3 origin;
      uniform vec3 originLow;
      uniform mat3 galaxyToView;
      uniform float pixelRatio;
      uniform vec2 pointClipMargin;
      uniform int extinctionSteps;
      uniform bool panorama;
      varying vec3 pointStyle;
      uniform vec3 reference;
      varying vec3 transmission;
      varying float fluxScale;
      ${galacticMedium}

      void main() {
        // Rebase before rotating to preserve sub-light-year detail near a system.
        vec3 offset = (position - origin) + (positionLow - originLow);
        if (!panorama) {
          gl_Position = projectionMatrix * vec4(galaxyToView * offset, 1.0);
          // Keep sprites that can overlap the viewport edge on implementations with guard bands.
          vec3 bounds = gl_Position.w * vec3(1.0 + pointClipMargin, 1.0);
          if (any(greaterThan(abs(gl_Position.xyz), bounds))) {
            gl_PointSize = 1.0;
            return;
          }
        }
        float distance = length(offset);
        vec3 direction = offset / max(distance, 0.000001);
        if (panorama) {
          gl_Position = vec4(atan(direction.z, direction.x) / ${pi},
            2.0 * asin(clamp(direction.y, -1.0, 1.0)) / ${pi}, 0.0, 1.0);
        }
        transmission = attenuationToStar(origin, direction, distance, extinctionSteps);
        float size = style.x + 0.75;
        fluxScale = 1.0;
        pointStyle = style;
        if (style.z > 2.5) {
          vec3 fromReference = (position - reference) + positionLow;
          float referenceDistance = length(fromReference);
          float relativeDistance = referenceDistance / max(distance, 0.05);
          // Catalog magnitudes already include extinction towards the reference observer.
          vec3 measuredTransmission = attenuationToStar(reference, fromReference / referenceDistance, referenceDistance, extinctionSteps);
          transmission /= max(measuredTransmission, vec3(0.04));
          float flux = exp2(-1.32877 * (style.x - 2.8)) * relativeDistance * relativeDistance;
          pointStyle.x = min(flux, 40.0);
          size = 1.2 + 0.82 * log2(1.0 + pointStyle.x);
        } else if (style.z > 0.5) {
          // Each point stands for an unresolved population with a bounded physical extent.
          float distanceScale = 30000.0 / sqrt(distance * distance + 10000.0 * 10000.0);
          fluxScale = distanceScale * distanceScale;
        }
        gl_PointSize = max(1.0, size * pixelRatio);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float radianceScale;
      uniform bool panorama;
      varying vec3 pointStyle;
      varying vec3 transmission;
      varying float fluxScale;

      void main() {
        float radius = length(gl_PointCoord - 0.5) * 2.0;
        float falloff = 1.0 - smoothstep(0.18, 1.0, radius);
        float tone = pointStyle.y;
        vec3 color = vec3(0.43, 0.54, 0.76);
        float light = tone * 0.78;
        if (pointStyle.z > 0.5) {
          color = tone < 0.76 ? vec3(0.26, 0.42, 0.83) : vec3(0.67, 0.44, 0.88);
          light = 0.10 + tone * 0.39;
        }
        if (pointStyle.z > 1.5) {
          color = vec3(1.0, 0.74, 0.48);
          light = 0.13 + tone * 0.56 + 1.9 * smoothstep(0.975, 1.0, tone);
        }
        if (pointStyle.z > 2.5) {
          color = mix(vec3(1.0, 0.67, 0.38), vec3(0.62, 0.78, 1.0), smoothstep(3500.0, 8500.0, tone));
          float area = pow(1.2 + 0.82 * log2(1.0 + pointStyle.x), 2.0);
          light = 1.10 * pointStyle.x / area;
        }
        gl_FragColor = vec4(transmission * color * light * fluxScale * (panorama ? 1.0 : radianceScale), falloff);
      }
    `,
  });
  const dots = new Points(pointsGeometry, pointsMaterial);
  dots.frustumCulled = false;
  scene.add(dots);

  const volumeGeometry = new PlaneGeometry(2, 2);
  const volumeMaterial = new ShaderMaterial({
    uniforms: { ...medium, origin, projectionToView, viewToGalaxy, panorama, radianceScale, volumeBrightness, volumeSteps },
    depthTest: false,
    depthWrite: false,
    vertexShader: /* glsl */ `
      varying vec2 screenPoint;
      void main() {
        screenPoint = position.xy;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 origin;
      uniform mat4 projectionToView;
      uniform mat3 viewToGalaxy;
      uniform float radianceScale;
      uniform float volumeBrightness;
      uniform int volumeSteps;
      uniform bool panorama;
      varying vec2 screenPoint;
      ${galacticMedium}

      void main() {
        vec3 ray;
        if (panorama) {
          float longitude = ${pi} * screenPoint.x;
          float latitude = 0.5 * ${pi} * screenPoint.y;
          ray = vec3(cos(latitude) * cos(longitude), sin(latitude), cos(latitude) * sin(longitude));
        } else {
          vec3 viewRay = (projectionToView * vec4(screenPoint, 0.0, 1.0)).xyz;
          ray = viewToGalaxy * normalize(viewRay);
        }
        float scale = panorama ? 1.0 : radianceScale;
        gl_FragColor = vec4(galaxyRadiance(origin, ray, volumeSteps) * (scale * volumeBrightness), 0.0);
      }
    `,
  });
  const volume = new Mesh(volumeGeometry, volumeMaterial);
  volume.frustumCulled = false;
  volumeScene.add(volume);

  const halfFloat = renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float');
  const volumeTarget = new WebGLRenderTarget(1, 1, { depthBuffer: false, ...(halfFloat ? { type: HalfFloatType } : {}) });
  const skyMaterial = new ShaderMaterial({
    uniforms: { source: { value: volumeTarget.texture } },
    depthTest: false,
    depthWrite: false,
    vertexShader: volumeMaterial.vertexShader,
    fragmentShader: /* glsl */ `
      uniform sampler2D source;
      varying vec2 screenPoint;
      void main() {
        gl_FragColor = vec4(texture2D(source, 0.5 + 0.5 * screenPoint).rgb, 0.0);
      }
    `,
  });
  const sky = new Mesh(volumeGeometry, skyMaterial);
  sky.frustumCulled = false;
  scene.add(sky);

  let cachedView: { frame: GalaxyFrame; density: number; brightness: number; quality: number } | undefined;

  function renderVolume(width: number, height: number) {
    // Only the smoothly varying volume is reduced. Projected stars stay at output resolution.
    const previous = renderer.getRenderTarget();
    const scale = Math.min(.52, Math.sqrt(125000 / (width * height)));
    volumeTarget.setSize(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
    renderer.setRenderTarget(volumeTarget);
    renderer.render(volumeScene, camera);
    renderer.setRenderTarget(previous);
  }

  function placeObserver(x: number, y: number, z: number) {
    origin.value.set(Math.fround(x), Math.fround(y), Math.fround(z));
    originLow.value.set(x - origin.value.x, y - origin.value.y, z - origin.value.z);

  }

  return {
    prepareShaders() {
      return Promise.all([renderer.compileAsync(volumeScene, camera), renderer.compileAsync(scene, camera)]);
    },
    draw(frame: GalaxyFrame, density: number, brightness = 1, quality = 1) {
      const [x, y] = frame.center ?? [.5, .5];
      const last = cachedView;
      const sameView = last && last.density === density && last.brightness === brightness && last.quality === quality
        && last.frame.width === frame.width && last.frame.height === frame.height && last.frame.verticalFov === frame.verticalFov
        && (last.frame.center?.[0] ?? .5) === x && (last.frame.center?.[1] ?? .5) === y
        && frame.position.every((value, i) => value === last.frame.position[i])
        && frame.forward.every((value, i) => value === last.frame.forward[i])
        && frame.up.every((value, i) => value === last.frame.up[i]);
      if (!sameView) {
        panorama.value = false;
        volumeBrightness.value = brightness;
        pixelRatio.value = density;
        setPointDetail(quality);
        volumeSteps.value = Math.round(5 + 7 * quality);
        // The largest sprite is under six CSS pixels wide. Allow for pixel rounding.
        pointClipMargin.value.set(8 / frame.width, 8 / frame.height);
        camera.fov = frame.verticalFov;
        camera.setViewOffset(frame.width, frame.height, (.5 - x) * frame.width, (.5 - y) * frame.height, frame.width, frame.height);
        camera.position.set(...frame.position);
        camera.up.set(...frame.up);
        camera.lookAt(target.set(...frame.forward).add(camera.position));
        camera.updateMatrixWorld();
        placeObserver(...frame.position);
        galaxyToView.value.setFromMatrix4(camera.matrixWorldInverse);
        projectionToView.value.copy(camera.projectionMatrixInverse);
        viewToGalaxy.value.setFromMatrix4(camera.matrixWorld);
        renderVolume(frame.width * density, frame.height * density);
        cachedView = { frame, density, brightness, quality };
      }
      renderer.render(scene, camera);
    },
    drawPanorama(position: Vec3) {
      cachedView = undefined;
      panorama.value = true;
      setPointDetail(1);
      volumeSteps.value = 12;
      volumeBrightness.value = systemGalaxyVolumeBrightness;
      pixelRatio.value = 1;
      placeObserver(...position);
      const output = renderer.getRenderTarget();
      renderVolume(output?.width ?? 2048, output?.height ?? 1024);
      renderer.render(scene, camera);
    },
    invalidate() { cachedView = undefined; },
    dispose() {
      formationTexture.dispose();
      volumeTarget.dispose();
      skyMaterial.dispose();
      pointsGeometry.dispose();
      pointsMaterial.dispose();
      volumeGeometry.dispose();
      volumeMaterial.dispose();
    },
  };
}
