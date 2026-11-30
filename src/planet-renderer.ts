import {
  DataTexture, Group, LinearFilter, Mesh, OrthographicCamera, RepeatWrapping, Scene,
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
  camera.position.z = 4;
  const sunlight = new Vector3(...sun);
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
      sun: { value: sunlight }, radius: { value: atmosphereRadius },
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
  const planetGroup = new Group();
  clouds.renderOrder = 1;
  atmosphere.renderOrder = 2;
  planetGroup.add(surface, clouds, atmosphere);
  scene.add(planetGroup);

  let viewportWidth = 0;
  let viewportHeight = 0;
  let pixelRatio = 0;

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
      camera.left = -centerX / pixelsPerUnit;
      camera.right = (width - centerX) / pixelsPerUnit;
      camera.top = centerY / pixelsPerUnit;
      camera.bottom = (centerY - height) / pixelsPerUnit;
      camera.updateProjectionMatrix();
    },
    draw(longitude: number, latitude: number, zoom: number) {
      surface.rotation.set(-latitude, longitude, 0, 'XYZ');
      clouds.rotation.set(-latitude, longitude * 1.045, 0, 'XYZ');
      planetGroup.scale.setScalar(zoom);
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
