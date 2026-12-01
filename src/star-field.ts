import {
  BufferGeometry, CustomBlending, Float32BufferAttribute, OneFactor, OneMinusSrcAlphaFactor,
  PerspectiveCamera, Points, Scene, ShaderMaterial, SrcAlphaFactor, ZeroFactor,
} from 'three';

const fieldOfView = 48;

export function createStarField(radianceScale: { value: number }) {
  const scene = new Scene();
  const camera = new PerspectiveCamera(fieldOfView, 1, 1, 150);
  const positions: number[] = [];
  const magnitudes: number[] = [];
  let seed = 671;

  function random() {
    seed = seed * 48271 % 2147483647;
    return seed / 2147483647;
  }

  for (let i = 0; i < 5600; i++) {
    const radius = 55 + random() * 75;
    const height = random() * 2 - 1;
    const azimuth = random() * 2 * Math.PI;
    const horizontal = radius * Math.sqrt(1 - height * height);
    positions.push(Math.cos(azimuth) * horizontal, radius * height, Math.sin(azimuth) * horizontal);
    magnitudes.push(random());
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setAttribute('magnitude', new Float32BufferAttribute(magnitudes, 1));
  const material = new ShaderMaterial({
    uniforms: { pixelRatio: { value: 1 }, radianceScale },
    vertexShader: /* glsl */ `
      attribute float magnitude;
      uniform float pixelRatio;
      varying float brightness;
      void main() {
        brightness = 0.18 + pow(magnitude, 1.6) * 0.76;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = pixelRatio * (1.25 + pow(magnitude, 4.0) * 2.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float radianceScale;
      varying float brightness;
      void main() {
        float fade = 1.0 - smoothstep(0.12, 0.5, length(gl_PointCoord - 0.5));
        gl_FragColor = vec4(vec3(0.31, 0.39, 0.66) * radianceScale, pow(brightness, 1.6) * fade);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: CustomBlending,
    blendSrc: SrcAlphaFactor,
    blendDst: OneMinusSrcAlphaFactor,
    blendSrcAlpha: ZeroFactor,
    blendDstAlpha: OneFactor,
  });
  const stars = new Points(geometry, material);
  scene.add(stars);
  let width = 1;
  let height = 1;

  return {
    scene,
    camera,
    resize(viewWidth: number, viewHeight: number, pixelRatio: number) {
      width = viewWidth;
      height = viewHeight;
      material.uniforms.pixelRatio.value = pixelRatio;
    },
    setProjection(fov = fieldOfView, centerX = .5, centerY = .5) {
      const x = (.5 - centerX) * width;
      const y = (.5 - centerY) * height;
      const view = camera.view;
      if (camera.fov === fov && view?.fullWidth === width && view.fullHeight === height && view.offsetX === x && view.offsetY === y) return;
      camera.fov = fov;
      camera.setViewOffset(width, height, x, y, width, height);
    },
    dispose() {
      geometry.dispose();
      material.dispose();
    },
  };
}
