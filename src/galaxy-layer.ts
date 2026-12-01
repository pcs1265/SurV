import {
  BufferGeometry, Float32BufferAttribute, Matrix3, Matrix4, Mesh, OneFactor, PerspectiveCamera,
  PlaneGeometry, Points, Scene, ShaderMaterial, SrcAlphaFactor, Vector3, WebGLRenderer, ZeroFactor, CustomBlending,
} from 'three';
import { systems } from './galaxy';
import type { GalaxyFrame } from './galaxy-camera';
import { distantStars, dust } from './galaxy-visuals';
import type { Vec3 } from './space-scene';

const pi = '3.141592653589793';

export function createGalaxyLayer(renderer: WebGLRenderer, radianceScale: { value: number }) {
  const camera = new PerspectiveCamera(48, 1, .000002, 850000);
  const scene = new Scene();
  const target = new Vector3();
  const origin = { value: new Vector3() };
  const originLow = { value: new Vector3() };
  const galaxyToView = { value: new Matrix3() };
  const projectionToView = { value: new Matrix4() };
  const viewToGalaxy = { value: new Matrix3() };
  const pixelRatio = { value: 1 };
  const panorama = { value: false };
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
  for (const system of systems) {
    positions.push(...system.position);
    styles.push(.8, system.star?.temperatureK ?? 3500, 3);
  }
  const pointsGeometry = new BufferGeometry();
  pointsGeometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  pointsGeometry.setAttribute('positionLow', new Float32BufferAttribute(positions.map(value => value - Math.fround(value)), 3));
  pointsGeometry.setAttribute('style', new Float32BufferAttribute(styles, 3));
  const pointsMaterial = new ShaderMaterial({
    uniforms: { origin, originLow, galaxyToView, pixelRatio, panorama, radianceScale },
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
      uniform bool panorama;
      varying vec3 pointStyle;
      varying float visibility;

      void main() {
        // Rebase before rotating to preserve sub-light-year detail near a system.
        vec3 offset = (position - origin) + (positionLow - originLow);
        float distance = length(offset);
        if (panorama) {
          vec3 direction = offset / max(distance, 0.01);
          gl_Position = vec4(atan(direction.z, direction.x) / ${pi},
            2.0 * asin(clamp(direction.y, -1.0, 1.0)) / ${pi}, 0.0, 1.0);
        } else {
          gl_Position = projectionMatrix * vec4(galaxyToView * offset, 1.0);
        }
        visibility = style.z > 2.5 ? smoothstep(0.0006, 0.008, distance) : 1.0;
        gl_PointSize = max(1.0, (style.x + 0.75) * pixelRatio);
        pointStyle = style;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float radianceScale;
      uniform bool panorama;
      varying vec3 pointStyle;
      varying float visibility;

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
          light = 1.2;
        }
        gl_FragColor = vec4(color * light * (panorama ? 1.0 : radianceScale), falloff * visibility);
      }
    `,
  });
  const dots = new Points(pointsGeometry, pointsMaterial);
  dots.frustumCulled = false;
  scene.add(dots);

  const volumeGeometry = new PlaneGeometry(2, 2);
  const volumeMaterial = new ShaderMaterial({
    uniforms: { origin, projectionToView, viewToGalaxy, panorama, radianceScale },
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
      uniform bool panorama;
      varying vec2 screenPoint;

      float column(vec3 ray, vec3 extent) {
        vec3 point = origin / extent;
        vec3 rate = ray / extent;
        float speed = length(rate);
        vec3 axis = rate / speed;
        float ahead = -dot(point, axis);
        vec3 closest = point + axis * ahead;
        return exp(-0.5 * dot(closest, closest)) * smoothstep(-1.8, 1.8, ahead) / (speed * 48000.0);
      }

      float spiralColumn(vec3 ray) {
        vec3 extent = vec3(29000.0, 1300.0, 29000.0);
        vec3 point = origin / extent;
        vec3 rate = ray / extent;
        float speed = length(rate);
        vec3 axis = rate / speed;
        float middle = -dot(point, axis);
        vec3 closest = point + axis * middle;
        if (dot(closest, closest) > 13.0) return 0.0;
        float first = max(0.0, middle - 2.8);
        float last = max(first, middle + 2.8);
        float stepLength = (last - first) / (3.0 * speed);
        if (stepLength < 1.0) return 0.0;

        float columnDensity = 0.0;
        for (int step = 0; step < 3; step++) {
          vec3 samplePoint = origin + ray * (first / speed + stepLength * (float(step) + 0.5));
          vec3 normalized = samplePoint / extent;
          float radius = length(samplePoint.xz);
          // Use the same winding as the seeded points along the four arms.
          float phase = atan(samplePoint.z, samplePoint.x) - 1.65 * log(1.0 + radius / 3600.0);
          float crest = 0.5 + 0.5 * cos(4.0 * phase);
          float arm = crest * crest * crest;
          float lane = mix(0.3, 1.0, smoothstep(70.0, 580.0, abs(samplePoint.y)));
          columnDensity += exp(-0.5 * dot(normalized, normalized)) * arm * lane;
        }
        return columnDensity * stepLength / 48000.0;
      }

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
        // Integrate the disk and central bulge along the same world-space ray at both scales.
        float disk = column(ray, vec3(27000.0, 1900.0, 27000.0));
        float bulge = column(ray, vec3(6100.0, 3000.0, 6100.0));
        vec3 light = vec3(0.0028, 0.0037, 0.011);
        light += vec3(0.10, 0.14, 0.25) * disk;
        light += vec3(0.30, 0.29, 0.48) * spiralColumn(ray);
        light += vec3(1.40, 0.86, 0.46) * bulge;
        gl_FragColor = vec4(light * (panorama ? 1.0 : radianceScale), 0.0);
      }
    `,
  });
  const volume = new Mesh(volumeGeometry, volumeMaterial);
  volume.frustumCulled = false;
  scene.add(volume);

  function placeObserver(x: number, y: number, z: number) {
    origin.value.set(Math.fround(x), Math.fround(y), Math.fround(z));
    originLow.value.set(x - origin.value.x, y - origin.value.y, z - origin.value.z);
  }

  return {
    draw(frame: GalaxyFrame, density: number) {
      const [x, y] = frame.center ?? [.5, .5];
      panorama.value = false;
      pixelRatio.value = density;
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
      renderer.render(scene, camera);
    },
    drawPanorama(position: Vec3) {
      panorama.value = true;
      pixelRatio.value = 1;
      placeObserver(...position);
      renderer.render(scene, camera);
    },
    dispose() {
      pointsGeometry.dispose();
      pointsMaterial.dispose();
      volumeGeometry.dispose();
      volumeMaterial.dispose();
    },
  };
}
