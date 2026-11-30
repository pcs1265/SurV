import {
  DataTexture, LinearFilter, Mesh, OrthographicCamera, RepeatWrapping, Scene,
  ShaderMaterial, SphereGeometry, Vector3, WebGLRenderer,
} from 'three';
import type { Planet } from './planets';
import {
  atmosphereRadius, atmosphereShader, cloudShader, sun, surfaceShader, vertexShader,
} from './planet-shaders';
import { createTexture, textureHeight, textureWidth } from './terrain';

export function createPlanetRenderer(canvas: HTMLCanvasElement) {
  const renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'low-power' });
  const scene = new Scene();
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
  clouds.renderOrder = 1;
  atmosphere.renderOrder = 2;
  scene.add(surface, clouds, atmosphere);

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
    resize(width: number, height: number) {
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
      renderer.setSize(width, height, false);
      const diameter = Math.min(width * .76, height * .79);
      camera.left = -width / diameter;
      camera.right = width / diameter;
      camera.top = height / diameter;
      camera.bottom = -height / diameter;
    },
    draw(longitude: number, latitude: number, zoom: number) {
      surface.rotation.set(-latitude, longitude, 0, 'XYZ');
      clouds.rotation.set(-latitude, longitude * 1.045, 0, 'XYZ');
      camera.zoom = zoom;
      camera.updateProjectionMatrix();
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
      renderer.dispose();
    },
  };
}
