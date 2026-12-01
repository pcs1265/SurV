import {
  BufferGeometry, Color, CustomBlending, DataTexture, Euler, Group, LinearFilter, LineBasicMaterial, LineLoop, Matrix3, Matrix4, Mesh,
  OneFactor, OneMinusSrcAlphaFactor, OrthographicCamera, PerspectiveCamera, RepeatWrapping, Scene,
  ShaderMaterial, SphereGeometry, SrcAlphaFactor, Vector2, Vector3, WebGLRenderer, ZeroFactor,
} from 'three';
import { rgbWavelengths, type AtmosphereOptics, type SceneLight, type ScenePlanet, type SpaceCamera, type SpaceScene, type Vec3 } from './space-scene';
import { atmosphereShader, surfaceShader, vertexShader } from './planet-shaders';
import { createTexture, textureHeight, textureWidth } from './terrain';
import { createStarField } from './star-field';
import { createEmissiveStar } from './emissive-star';
import { createStellarBloom } from './stellar-bloom';
import { createSpinTransform } from './render-rotation';

function spectralCoefficient(depth: number, height: number, exponent: number) {
  return new Vector3(...rgbWavelengths.map(wavelength => depth / height * (550 / wavelength) ** exponent) as [number, number, number]);
}

function setOptics(uniforms: ReturnType<typeof opticalUniforms>, optics?: AtmosphereOptics) {
  const { molecules, aerosols, absorption, airglow } = optics ?? {};
  uniforms.atmosphereRadius.value = 1 + (optics?.height ?? 0);
  uniforms.scaleHeights.value.set(molecules?.scaleHeight ?? 1, aerosols?.scaleHeight ?? 1, absorption?.scaleHeight ?? 1);
  uniforms.molecularCoefficient.value.copy(spectralCoefficient(molecules?.opticalDepth550 ?? 0, molecules?.scaleHeight ?? 1, 4));
  uniforms.aerosolExtinction.value.copy(spectralCoefficient(aerosols?.opticalDepth550 ?? 0, aerosols?.scaleHeight ?? 1, aerosols?.angstromExponent ?? 0));
  uniforms.aerosolScattering.value.set(...(aerosols?.singleScatteringAlbedo ?? [0, 0, 0])).multiply(uniforms.aerosolExtinction.value);
  uniforms.aerosolAsymmetry.value.set(...(aerosols?.asymmetry ?? [0, 0, 0]));
  uniforms.absorptionCoefficient.value.set(...(absorption?.opticalDepth ?? [0, 0, 0])).divideScalar(absorption?.scaleHeight ?? 1);
  uniforms.emission.value.set(...(airglow?.emission ?? [0, 0, 0]));
  uniforms.emissionLayer.value.set(airglow?.altitude ?? 0, airglow?.width ?? 1);
}

function opticalUniforms() {
  return {
    bodyRadius: { value: 1 },
    exposure: { value: 1 },
    centerInView: { value: new Vector3() },
    perspective: { value: false },
    atmosphereRadius: { value: 1 },
    sunDirection: { value: new Vector3() },
    sunlight: { value: new Vector3() },
    solarAngularRadius: { value: 0.005 },
    scaleHeights: { value: new Vector3() },
    molecularCoefficient: { value: new Vector3() },
    aerosolExtinction: { value: new Vector3() },
    aerosolScattering: { value: new Vector3() },
    aerosolAsymmetry: { value: new Vector3() },
    absorptionCoefficient: { value: new Vector3() },
    emission: { value: new Vector3() },
    emissionLayer: { value: new Vector2() },
  };
}

function createPlanetMesh(geometry: SphereGeometry, captureStellarCoverage: { value: boolean }) {
  const optics = opticalUniforms();
  const terrain = { value: null as DataTexture | null };
  const cloudAltitude = { value: 0 };
  const viewToBody = { value: new Matrix3() };
  const surfaceMaterial = new ShaderMaterial({
    uniforms: {
      ...optics, terrain, cloudAltitude, viewToBody, captureStellarCoverage,
      mapFill: { value: 0 },
    },
    vertexShader,
    fragmentShader: surfaceShader,
  });
  const atmosphereMaterial = new ShaderMaterial({
    uniforms: optics,
    vertexShader,
    fragmentShader: atmosphereShader,
    transparent: true,
    depthWrite: false,
    blending: CustomBlending,
    blendSrc: OneFactor,
    blendDst: OneMinusSrcAlphaFactor,
    blendSrcAlpha: OneFactor,
    blendDstAlpha: OneMinusSrcAlphaFactor,
  });
  const atmosphere = new Mesh(geometry, atmosphereMaterial);
  const group = new Group();
  group.add(new Mesh(geometry, surfaceMaterial), atmosphere);
  const rotation = new Euler();
  const transform = new Matrix4();
  const spinTransform = createSpinTransform();
  let spin: ScenePlanet['spin'];
  let physicalRadius = 1;

  return {
    group,
    update(planet: ScenePlanet, texture: DataTexture) {
      group.position.set(...planet.position);
      group.scale.setScalar(planet.radius);
      const angles: Vec3 = planet.rotation ?? [0, 0, 0];
      group.setRotationFromEuler(rotation.set(...angles));
      spin = planet.spin;
      physicalRadius = planet.radius;
      terrain.value = texture;
      cloudAltitude.value = planet.appearance.cloudAltitude ?? 0;
      setOptics(optics, planet.appearance.atmosphere);
      atmosphere.visible = Boolean(planet.appearance.atmosphere);
      atmosphere.scale.setScalar(optics.atmosphereRadius.value);
    },
    prepareView(
      camera: OrthographicCamera | PerspectiveCamera, light: SceneLight, perspective: boolean,
      elapsedHours: number, exposure: number, minimumAngularRadius: number,
    ) {
      optics.centerInView.value.copy(group.position).applyMatrix4(camera.matrixWorldInverse);
      const depth = -optics.centerInView.value.z;
      // The map enlarges the rendered globe only. Its position and illumination still use world units.
      const displayRadius = Math.max(physicalRadius, depth * minimumAngularRadius);
      optics.bodyRadius.value = displayRadius;
      // Fill makes small map globes readable and recedes as they return to physical scale.
      surfaceMaterial.uniforms.mapFill.value = .28 * (1 - physicalRadius / displayRadius);
      group.scale.setScalar(displayRadius);
      if (spin) group.quaternion.copy(spinTransform(spin, elapsedHours));
      group.updateMatrixWorld(true);
      // Atmospheric opacity attenuates the star mask only in the offscreen pass.
      atmosphereMaterial.blendSrcAlpha = captureStellarCoverage.value ? ZeroFactor : OneFactor;
      const direction = optics.sunDirection.value.set(...light.position).sub(group.position);
      const distance = Math.max(direction.length(), 0.0001);
      optics.sunlight.value.set(...light.color).multiplyScalar(light.irradiance / (distance * distance));
      optics.solarAngularRadius.value = Math.max(0.0001, Math.asin(Math.min(1, light.radius / distance)));
      direction.transformDirection(camera.matrixWorldInverse);
      optics.perspective.value = perspective;
      optics.exposure.value = exposure;
      transform.copy(group.matrixWorld).invert().multiply(camera.matrixWorld);
      viewToBody.value.setFromMatrix4(transform);
    },
    dispose() {
      surfaceMaterial.dispose();
      atmosphereMaterial.dispose();
      group.removeFromParent();
    },
  };
}

interface BodyDisplay {
  starRadius?: number;
  planetRadius?: number;
  highlightRadius?: { id: string; radius: number };
  stellarGlare?: number;
}

export function createSpaceRenderer(canvas: HTMLCanvasElement) {
  const renderer = new WebGLRenderer({ canvas, antialias: true, premultipliedAlpha: false, powerPreference: 'low-power' });
  renderer.autoClear = false;
  const background = new Color(0x080b17);
  const captureBackground = background.clone().convertLinearToSRGB();
  renderer.setClearColor(background, 1);
  const bloom = createStellarBloom(renderer);
  const captureStellarCoverage = { value: false };
  const scene = new Scene();
  const orbitGroup = new Group();
  orbitGroup.visible = false;
  scene.add(orbitGroup);
  const orbitMaterial = new LineBasicMaterial({
    color: 0xa3baf1, opacity: .55, transparent: true, depthWrite: false,
    blending: CustomBlending, blendSrc: SrcAlphaFactor, blendDst: OneMinusSrcAlphaFactor,
    // Map paths annotate the scene without changing the stellar coverage mask.
    blendSrcAlpha: ZeroFactor, blendDstAlpha: OneFactor,
  });
  const selectedOrbitMaterial = orbitMaterial.clone();
  selectedOrbitMaterial.color.setHex(0xcafa89);
  selectedOrbitMaterial.opacity = .75;
  const orbits = new Map<string, LineLoop<BufferGeometry, LineBasicMaterial>>();
  function clearOrbits() {
    for (const line of orbits.values()) line.geometry.dispose();
    orbitGroup.clear();
    orbits.clear();
  }
  const sky = createStarField();
  const star = createEmissiveStar(scene, sky.scene);
  const geometry = new SphereGeometry(1, 80, 56);
  const orthographicCamera = new OrthographicCamera();
  const perspectiveCamera = new PerspectiveCamera();
  const target = new Vector3();
  const projected = new Vector3();
  const glareEmission = new Vector3();
  let activeCamera: OrthographicCamera | PerspectiveCamera;
  const bodies = new Map<string, ReturnType<typeof createPlanetMesh>>();
  const textures = new Map<string, DataTexture>();
  let light: SceneLight | undefined;
  let width = 0, height = 0, density = 0;

  return {
    setScene(world: SpaceScene) {
      light = world.light;
      clearOrbits();
      orbitGroup.visible = false;
      for (const { planetId, points } of world.orbits ?? []) {
        const geometry = new BufferGeometry().setFromPoints(points.map(point => new Vector3(...point)));
        const line = new LineLoop(geometry, orbitMaterial);
        orbitGroup.add(line);
        orbits.set(planetId, line);
      }
      const active = new Set<string>();
      const inUse = new Set<string>();
      for (const planet of world.planets) {
        active.add(planet.id);
        const key = `${planet.appearance.terrain}:${planet.appearance.seed}`;
        inUse.add(key);
        let texture = textures.get(key);
        if (!texture) {
          texture = new DataTexture(createTexture(planet.appearance), textureWidth, textureHeight);
          texture.wrapS = RepeatWrapping;
          texture.magFilter = LinearFilter;
          texture.minFilter = LinearFilter;
          texture.needsUpdate = true;
          textures.set(key, texture);
        }
        let body = bodies.get(planet.id);
        if (!body) {
          body = createPlanetMesh(geometry, captureStellarCoverage);
          bodies.set(planet.id, body);
          scene.add(body.group);
        }
        body.update(planet, texture);
      }
      for (const [id, body] of bodies) {
        if (active.has(id)) continue;
        body.dispose();
        bodies.delete(id);
      }
      for (const [key, texture] of textures) {
        if (inUse.has(key)) continue;
        texture.dispose();
        textures.delete(key);
      }
    },
    resize(pixelWidth: number, pixelHeight: number) {
      const nextWidth = Math.max(1, Math.round(pixelWidth));
      const nextHeight = Math.max(1, Math.round(pixelHeight));
      const nextDensity = Math.min(window.devicePixelRatio || 1, 1.5);
      if (width === nextWidth && height === nextHeight && density === nextDensity) return;
      width = nextWidth;
      height = nextHeight;
      density = nextDensity;
      renderer.setPixelRatio(density);
      renderer.setSize(width, height, false);
      sky.resize(width, height, density);
    },
    setPlanetPosition(id: string, position: Vec3) {
      bodies.get(id)?.group.position.set(...position);
    },
    showOrbits(selectedId: string, opacity: number) {
      orbitGroup.visible = opacity > 0;
      if (!orbitGroup.visible) return;
      orbitMaterial.opacity = .55 * opacity;
      selectedOrbitMaterial.opacity = .75 * opacity;
      for (const [planetId, line] of orbits) {
        line.material = planetId === selectedId ? selectedOrbitMaterial : orbitMaterial;
      }
    },
    project(position: Vec3) {
      projected.set(...position).applyMatrix4(activeCamera.matrixWorldInverse);
      if (-projected.z < activeCamera.near || -projected.z > activeCamera.far) return;
      projected.applyMatrix4(activeCamera.projectionMatrix);
      return { x: (projected.x + 1) / 2, y: (1 - projected.y) / 2 };
    },
    draw(view: SpaceCamera, elapsedHours = 0, frameLight = light, display: BodyDisplay = {}) {
      const camera = view.projection === 'orthographic' ? orthographicCamera : perspectiveCamera;
      activeCamera = camera;
      camera.near = view.near;
      camera.far = view.far;
      let centerX: number, centerY: number;
      if (view.projection === 'orthographic') {
        const { left, right, top, bottom } = view.bounds;
        Object.assign(orthographicCamera, view.bounds);
        orthographicCamera.updateProjectionMatrix();
        centerX = -left / (right - left);
        centerY = top / (top - bottom);
      } else {
        [centerX, centerY] = view.center ?? [.5, .5];
        const w = Math.max(1, width);
        const h = Math.max(1, height);
        perspectiveCamera.fov = view.verticalFov;
        perspectiveCamera.setViewOffset(w, h, (.5 - centerX) * w, (.5 - centerY) * h, w, h);
      }
      camera.position.set(...view.position);
      camera.up.set(...(view.up ?? [0, 1, 0]));
      camera.lookAt(target.set(...view.target));
      camera.updateMatrixWorld();
      sky.camera.quaternion.copy(camera.quaternion);
      sky.setProjection(view.projection === 'perspective' ? view.verticalFov : undefined, centerX, centerY);
      sky.camera.updateMatrixWorld();
      const exposure = view.exposure ?? 1;
      const viewportHeight = Math.max(1, height);
      const { starRadius = 0, planetRadius = 0, highlightRadius, stellarGlare = 1 } = display;
      const starBounds = star.update(frameLight, camera, sky.camera, elapsedHours, exposure, starRadius / viewportHeight);
      captureStellarCoverage.value = Boolean(starBounds);
      if (frameLight) {
        const perspective = view.projection === 'perspective';
        const anglePerPixel = perspective ? 2 / (viewportHeight * camera.projectionMatrix.elements[5]) : 0;
        for (const [id, body] of bodies) {
          const pixels = highlightRadius?.id === id ? Math.max(planetRadius, highlightRadius.radius) : planetRadius;
          const angle = pixels * anglePerPixel;
          body.prepareView(camera, frameLight, perspective, elapsedHours, exposure, angle / Math.hypot(1, angle));
        }
      }
      if (starBounds) {
        glareEmission.copy(star.emission).multiplyScalar(stellarGlare);
        bloom.begin(canvas.width, canvas.height, starBounds, glareEmission);
      }
      renderer.setClearColor(starBounds ? captureBackground : background, starBounds ? 0 : 1);
      renderer.clear();
      renderer.render(sky.scene, sky.camera);
      renderer.clearDepth();
      renderer.render(scene, camera);
      if (starBounds) bloom.present();
    },
    dispose() {
      for (const body of bodies.values()) body.dispose();
      for (const texture of textures.values()) texture.dispose();
      geometry.dispose();
      clearOrbits();
      orbitMaterial.dispose();
      selectedOrbitMaterial.dispose();
      star.dispose();
      bloom.dispose();
      sky.dispose();
      renderer.dispose();
    },
  };
}
