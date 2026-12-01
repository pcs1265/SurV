import {
  BufferGeometry, Camera, CustomBlending, Float32BufferAttribute, Mesh, OneFactor, PlaneGeometry,
  Points, Scene, ShaderMaterial, SrcAlphaFactor, Vector2, WebGLRenderer, ZeroFactor,
} from 'three';
import { createHdrPipeline } from './hdr-pipeline';
import type { Vec3 } from './space-scene';

export function createGalaxyRenderer(
  canvas: HTMLCanvasElement,
  dust: readonly { position: Vec3; size: number; tone: number; central: boolean }[],
  backgroundStars: readonly { x: number; y: number; size: number; opacity: number }[],
) {
  const renderer = new WebGLRenderer({ canvas, alpha: false, antialias: false, powerPreference: 'low-power' });
  renderer.autoClear = false;
  const hdr = createHdrPipeline(renderer, false);
  const camera = new Camera();
  const scene = new Scene();
  const size = { value: new Vector2() };
  const pivot = { value: new Vector2() };
  const mapScale = { value: 1 };
  const longitude = { value: new Vector2() };
  const latitude = { value: new Vector2() };
  const pixelRatio = { value: 1 };
  const positions: number[] = [];
  const styles: number[] = [];
  for (const star of backgroundStars) {
    positions.push(star.x, star.y, 0);
    styles.push(star.size, star.opacity, 0);
  }
  for (const star of dust) {
    positions.push(...star.position);
    styles.push(star.size, star.tone, star.central ? 2 : 1);
  }
  const pointsGeometry = new BufferGeometry();
  pointsGeometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  pointsGeometry.setAttribute('style', new Float32BufferAttribute(styles, 3));
  const pointsMaterial = new ShaderMaterial({
    uniforms: { size, pivot, mapScale, longitude, latitude, pixelRatio, radianceScale: hdr.radianceScale },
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
      uniform vec2 size;
      uniform vec2 pivot;
      uniform float mapScale;
      uniform vec2 longitude;
      uniform vec2 latitude;
      uniform float pixelRatio;
      varying vec3 pointStyle;

      void main() {
        vec2 pixel = position.xy * size;
        if (style.z > 0.5) {
          float across = dot(position.xz, longitude);
          float depth = dot(position.xz, vec2(-longitude.y, longitude.x));
          pixel = pivot + mapScale * vec2(across, depth * latitude.y - position.y * latitude.x);
        }
        vec2 clip = pixel / size * 2.0 - 1.0;
        gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
        gl_PointSize = max(1.0, (style.x + 0.75) * pixelRatio);
        pointStyle = style;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float radianceScale;
      varying vec3 pointStyle;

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
        gl_FragColor = vec4(color * light * radianceScale, falloff);
      }
    `,
  });
  const dots = new Points(pointsGeometry, pointsMaterial);
  dots.frustumCulled = false;
  scene.add(dots);

  const backgroundGeometry = new PlaneGeometry(2, 2);
  const backgroundMaterial = new ShaderMaterial({
    uniforms: { size, pivot, mapScale, latitude, radianceScale: hdr.radianceScale },
    depthTest: false,
    depthWrite: false,
    vertexShader: /* glsl */ `
      varying vec2 point;
      void main() {
        point = vec2(uv.x, 1.0 - uv.y);
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec2 size;
      uniform vec2 pivot;
      uniform float mapScale;
      uniform vec2 latitude;
      uniform float radianceScale;
      varying vec2 point;

      void main() {
        vec2 offset = point * size - pivot;
        offset.y /= max(0.18, abs(latitude.y));
        float radius = length(offset) / max(1.0, 24000.0 * mapScale);
        vec3 light = vec3(0.0028, 0.0037, 0.011);
        light += vec3(0.018, 0.025, 0.058) * exp(-radius * radius * 3.8);
        light += vec3(0.135, 0.075, 0.032) * exp(-radius * 5.9);
        gl_FragColor = vec4(light * radianceScale, 0.0);
      }
    `,
  });
  const background = new Mesh(backgroundGeometry, backgroundMaterial);
  background.frustumCulled = false;
  scene.add(background);

  return {
    draw(width: number, height: number, scale: number, x: number, y: number, heading: number, tilt: number) {
      const density = Math.min(window.devicePixelRatio || 1, 1.5, Math.sqrt(1_450_000 / (width * height)));
      if (size.value.x !== width || size.value.y !== height || pixelRatio.value !== density) {
        renderer.setPixelRatio(density);
        renderer.setSize(width, height, false);
      }
      size.value.set(width, height);
      pivot.value.set(x, y);
      longitude.value.set(Math.cos(heading), Math.sin(heading));
      latitude.value.set(Math.cos(tilt), Math.sin(tilt));
      pixelRatio.value = density;
      mapScale.value = scale;
      hdr.begin(canvas.width, canvas.height);
      renderer.render(scene, camera);
      hdr.present();
    },
    dispose() {
      hdr.dispose();
      pointsGeometry.dispose();
      pointsMaterial.dispose();
      backgroundGeometry.dispose();
      backgroundMaterial.dispose();
      renderer.dispose();
    },
  };
}
