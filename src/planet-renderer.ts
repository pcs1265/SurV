import {
  DataTexture, LinearFilter, Mesh, OrthographicCamera, RepeatWrapping, Scene,
  ShaderMaterial, SphereGeometry, Vector3, WebGLRenderer,
} from 'three';
import type { Planet } from './planets';
import {
  atmosphereRadius, atmosphereShader, cloudShader, sun, surfaceShader, vertexShader,
} from './planet-shaders';
import { createTexture, textureHeight, textureWidth } from './terrain';
import { createStarField } from './star-field';

export function createPlanetRenderer(canvas: HTMLCanvasElement) {
  const renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'low-power' });
  const scene = new Scene();
  const sky = createStarField();
  renderer.autoClear = false;
  const camera = new OrthographicCamera(-1, 1, 1, -1, .1, 12);
  const sunlight = new Vector3(...sun);
  const sunlightInView = new Vector3();
  const planetCenter = new Vector3();
  const orbitRadius = 4;
  const textures = new Map<string, DataTexture>();
  const terrain = { value: null as DataTexture | null };

  const surfaceGeometry = new SphereGeometry(1, 80, 56);
  const cloudGeometry = new SphereGeometry(1.008, 80, 56);
  const atmosphereGeometry = new SphereGeometry(atmosphereRadius, 80, 56);

  const surfaceMaterial = new ShaderMaterial({
    uniforms: { terrain, sun: { value: sunlight } },
    vertexShader,
    fragmentShader: surfaceShader,
  });
  const cloudMaterial = new ShaderMaterial({
    uniforms: { terrain, sun: { value: sunlight } },
    vertexShader,
    fragmentShader: cloudShader,
    transparent: true,
    depthWrite: false,
  });
  const atmosphereMaterial = new ShaderMaterial({
    uniforms: {
      sun: { value: sunlightInView }, radius: { value: atmosphereRadius },
      pigment: { value: new Vector3() }, molecular: { value: 0 }, aerosol: { value: 0 },
    },
    vertexShader,
    fragmentShader: atmosphereShader,
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });

  const surface = new Mesh(surfaceGeometry, surfaceMaterial);
  const clouds = new Mesh(cloudGeometry, cloudMaterial);
  const atmosphere = new Mesh(atmosphereGeometry, atmosphereMaterial);
  clouds.renderOrder = 1;
  atmosphere.renderOrder = 2;
  scene.add(surface, clouds, atmosphere);

  let viewportWidth = 0;
  let viewportHeight = 0;
  let pixelRatio = 0;
  let framing = { left: -1, right: 1, top: 1, bottom: -1 };

  return {
    setPlanet(planet: Planet) {
      let texture = textures.get(planet.id);
      if (!texture) {
        texture = new DataTexture(createTexture(planet), textureWidth, textureHeight);
        texture.wrapS = RepeatWrapping;
        texture.magFilter = LinearFilter;
        texture.minFilter = LinearFilter;
        texture.needsUpdate = true;
        textures.set(planet.id, texture);
      }
      terrain.value = texture;
      clouds.visible = planet.terrain === 'ocean';
      atmosphereMaterial.uniforms.pigment.value.set(
        ...([1, 3, 5].map(index => parseInt(planet.atmosphere.slice(index, index + 2), 16) / 255) as [number, number, number]),
      );
      atmosphereMaterial.uniforms.molecular.value = planet.scattering.molecular;
      atmosphereMaterial.uniforms.aerosol.value = planet.scattering.aerosol;
    },
    layout(canvasBounds: DOMRectReadOnly, stageBounds: DOMRectReadOnly) {
      const width = Math.max(1, Math.round(canvasBounds.width));
      const height = Math.max(1, Math.round(canvasBounds.height));
      const density = Math.min(window.devicePixelRatio || 1, 1.5);
      if (width !== viewportWidth || height !== viewportHeight || density !== pixelRatio) {
        viewportWidth = width;
        viewportHeight = height;
        pixelRatio = density;
        renderer.setPixelRatio(density);
        renderer.setSize(width, height, false);
        sky.resize(width, height, density);
      }
      const pixelsPerUnit = Math.max(1, Math.min(stageBounds.width * .76, stageBounds.height * .79) / 2);
      const centerX = stageBounds.left + stageBounds.width / 2 - canvasBounds.left;
      const centerY = stageBounds.top + stageBounds.height / 2 - canvasBounds.top;
      framing = {
        left: -centerX / pixelsPerUnit,
        right: (width - centerX) / pixelsPerUnit,
        top: centerY / pixelsPerUnit,
        bottom: (centerY - height) / pixelsPerUnit,
      };
    },
    draw(longitude: number, latitude: number, zoom: number) {
      const horizontalRadius = orbitRadius * Math.cos(latitude);
      camera.position.set(
        -horizontalRadius * Math.sin(longitude),
        -orbitRadius * Math.sin(latitude),
        horizontalRadius * Math.cos(longitude),
      );
      camera.lookAt(planetCenter);
      camera.updateMatrixWorld();
      sunlightInView.copy(sunlight).transformDirection(camera.matrixWorldInverse);
      sky.camera.quaternion.copy(camera.quaternion);

      camera.left = framing.left / zoom;
      camera.right = framing.right / zoom;
      camera.top = framing.top / zoom;
      camera.bottom = framing.bottom / zoom;
      camera.updateProjectionMatrix();
      renderer.clear();
      renderer.render(sky.scene, sky.camera);
      renderer.clearDepth();
      renderer.render(scene, camera);
    },
    dispose() {
      for (const texture of textures.values()) texture.dispose();
      surfaceGeometry.dispose();
      cloudGeometry.dispose();
      atmosphereGeometry.dispose();
      surfaceMaterial.dispose();
      cloudMaterial.dispose();
      atmosphereMaterial.dispose();
      sky.dispose();
      renderer.dispose();
    },
  };
}
