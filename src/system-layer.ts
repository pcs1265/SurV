import {
  BufferGeometry, CubeTexture, CustomBlending, DataTexture, Euler, Frustum, Group, LinearFilter, LinearMipmapLinearFilter, LineBasicMaterial, LineLoop, Matrix3, Matrix4, Mesh,
  OneFactor, OneMinusSrcAlphaFactor, OrthographicCamera, PerspectiveCamera, RepeatWrapping,
  Scene, ShaderMaterial, Sphere, SphereGeometry, SrcAlphaFactor, type Texture, Vector2, Vector3, Vector4, WebGLRenderer, ZeroFactor,
} from 'three';
import { atmosphereLayerThickness, rgbWavelengths, type AtmosphereLayer, type AtmosphereOptics, type SceneLight, type ScenePlanet, type SpaceCamera, type SpaceScene, type Vec3 } from './space-scene';
import { orderedAtmosphereLayers } from './atmosphere-layers';
import { createAtmosphereSimulation } from './atmosphere-simulation';
import { atmosphereShader, gasDeckShader, surfaceShader, vertexShader } from './planet-shaders';
import { createGlobeTexture, textureWidth } from './terrain';
import { createEmissiveStar } from './emissive-star';
import { createSpinTransform } from './render-rotation';
import { hash, TAU } from './spherical-noise';
import { createBlackHoleRenderer } from './black-hole-renderer';
import { createBlackHoleSky } from './black-hole-sky';
import { createSolarTransmissionBaker, createSolarTransmissionTarget } from './solar-transmission';
import type { PlanetTextureRequest, PlanetTextureResult } from './planet-texture-worker';

const initialTextureWidth = 64;
function sceneTexture(data: Uint8Array, width: number, height: number) {
  const texture = new DataTexture(data, width, height);
  texture.wrapS = RepeatWrapping;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

function globeTexture(data: ReturnType<typeof createGlobeTexture>) {
  if (!data.faces) return sceneTexture(data.surface, data.width, data.height);
  const texture = new CubeTexture(data.faces.map(face => new DataTexture(face, data.size, data.size)));
  texture.generateMipmaps = true;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.needsUpdate = true;
  return texture;
}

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
    solarCount: { value: 0 },
    sunDirection: { value: [new Vector3(), new Vector3()] },
    sunlight: { value: [new Vector3(), new Vector3()] },
    solarAngularRadius: { value: [.005, .005] },
    scaleHeights: { value: new Vector3() },
    molecularCoefficient: { value: new Vector3() },
    aerosolExtinction: { value: new Vector3() },
    aerosolScattering: { value: new Vector3() },
    aerosolAsymmetry: { value: new Vector3() },
    absorptionCoefficient: { value: new Vector3() },
    emission: { value: new Vector3() },
    emissionLayer: { value: new Vector2() },
    viewToBody: { value: new Matrix3() },
    weatherDetail: { value: 0 },
    weatherMap: { value: null as DataTexture | null },
    weatherGrid: { value: new Vector3() },
    weatherRows: { value: [] as number[] },
    layerColors: { value: [] as Vector3[] },
    upperColors: { value: [] as Vector3[] },
    bodyToMagnetic: { value: new Matrix3() },
    hydrogenAuroras: { value: [] as boolean[] },
    layerParameters: { value: [] as Vector4[] },
    layerBoundaries: { value: [] as number[] },
    atmosphereMotion: { value: new Vector2() },
    sampleQuality: { value: 1 },
    solarTransmissionTable: { value: null as Texture | null },
    useSolarTransmissionTable: { value: false },
    terrain: { value: null as DataTexture | null },
    surfaceTerrain: { value: null as CubeTexture | null },
    gasGiant: { value: false },
  };
}

function createPlanetMesh(
  geometry: SphereGeometry, radianceScale: { value: number }, solarBaker: ReturnType<typeof createSolarTransmissionBaker>,
) {
  const optics = { ...opticalUniforms(), radianceScale };
  const surfaceMaterial = new ShaderMaterial({
    defines: { ATMOSPHERE_LAYERS: 0 },
    uniforms: optics,
    vertexShader,
    fragmentShader: surfaceShader,
  });
  const gasDeckMaterial = new ShaderMaterial({
    uniforms: { bodyRadius: optics.bodyRadius, centerInView: optics.centerInView, perspective: optics.perspective },
    vertexShader,
    fragmentShader: gasDeckShader,
  });
  const atmosphereMaterial = new ShaderMaterial({
    defines: { ATMOSPHERE_LAYERS: 0 },
    uniforms: optics,
    vertexShader,
    fragmentShader: atmosphereShader,
    transparent: true,
    depthWrite: false,
    blending: CustomBlending,
    blendSrc: OneFactor,
    blendDst: OneMinusSrcAlphaFactor,
    blendSrcAlpha: ZeroFactor,
    blendDstAlpha: OneMinusSrcAlphaFactor,
  });
  const atmosphere = new Mesh(geometry, atmosphereMaterial);
  const surface = new Mesh(geometry, surfaceMaterial);
  const group = new Group();
  group.add(surface, atmosphere);
  const rotation = new Euler();
  const transform = new Matrix4();
  const spinTransform = createSpinTransform();
  let spin: ScenePlanet['spin'];
  let wind = 0;
  let weatherOffset = 0;
  let weather: ReturnType<typeof createAtmosphereSimulation> | undefined;
  let weatherInput: { layers: readonly AtmosphereLayer[]; appearance: ScenePlanet['appearance'] } | undefined;
  let solarTable: ReturnType<typeof createSolarTransmissionTarget> | undefined;
  let solarTableReady = false;

  function setTexture(texture: DataTexture | CubeTexture) {
    optics.terrain.value = texture instanceof DataTexture ? texture : null;
    optics.surfaceTerrain.value = texture instanceof CubeTexture ? texture : null;
  }

  return {
    group,
    get atmosphereRadius() { return optics.atmosphereRadius.value; },
    invalidateSolarTable() { solarTableReady = false; },
    setGeometry(next: SphereGeometry) {
      surface.geometry = atmosphere.geometry = next;
    },
    setTexture,
    update(planet: ScenePlanet, texture: DataTexture | CubeTexture, layers: readonly AtmosphereLayer[]) {
      group.visible = true;
      solarTableReady = false;
      group.position.set(...planet.position);
      group.scale.setScalar(planet.radius);
      const angles: Vec3 = planet.rotation ?? [0, 0, 0];
      group.setRotationFromEuler(rotation.set(...angles));
      spin = planet.spin;
      optics.bodyRadius.value = planet.radius;
      setTexture(texture);
      const gasGiant = planet.appearance.terrain === 'gas';
      const seed = planet.appearance.seed;
      wind = (.012 + .012 * hash(0, 0, 0, seed)) * (hash(1, 0, 0, seed) < .5 ? -1 : 1);
      weatherOffset = hash(2, 0, 0, seed) * TAU;
      optics.weatherMap.value?.dispose();
      weather = undefined;
      weatherInput = layers.length ? { layers, appearance: planet.appearance } : undefined;
      optics.weatherMap.value = null;
      optics.weatherDetail.value = 0;
      optics.weatherRows.value = layers.map(() => 0);
      optics.gasGiant.value = gasGiant;
      // The unit sphere covers the smaller cloud deck even at low tessellation.
      surface.material = gasGiant ? gasDeckMaterial : surfaceMaterial;
      setOptics(optics, planet.appearance.atmosphere);
      if (gasGiant) optics.atmosphereRadius.value = Math.max(optics.atmosphereRadius.value, 1.09);
      optics.layerColors.value = layers.map(layer => new Vector3(...layer.color));
      optics.upperColors.value = layers.map(layer => new Vector3(...(layer.kind === 'aurora' ? layer.upperColor ?? layer.color : layer.color)));
      optics.hydrogenAuroras.value = layers.map(layer => layer.kind === 'aurora' && layer.spectrum === 'hydrogen');
      const tilt = (.12 + .12 * hash(11, 0, 0, seed));
      const azimuth = TAU * hash(12, 0, 0, seed);
      optics.bodyToMagnetic.value.setFromMatrix4(new Matrix4().makeRotationFromEuler(new Euler(tilt, azimuth, 0, 'YXZ'))).transpose();
      const boundaries: number[] = [];
      optics.layerParameters.value = layers.map(layer => {
        const base = 1 + layer.altitude;
        const thickness = atmosphereLayerThickness(layer);
        boundaries.push(base, base + thickness);
        return layer.kind === 'aurora'
          ? new Vector4(base, layer.latitude, layer.intensity, thickness)
          : new Vector4(base, -1, layer.opacity, thickness);
      });
      boundaries.sort((a, b) => b - a);
      optics.layerBoundaries.value = boundaries;
      if (boundaries.length) optics.atmosphereRadius.value = Math.max(optics.atmosphereRadius.value, boundaries[0]);
      for (const material of [surfaceMaterial, atmosphereMaterial]) {
        if (material.defines.ATMOSPHERE_LAYERS === layers.length && material.defines.ATMOSPHERE_BOUNDARIES === boundaries.length) continue;
        material.defines.ATMOSPHERE_LAYERS = layers.length;
        material.defines.ATMOSPHERE_BOUNDARIES = boundaries.length;
        material.needsUpdate = true;
      }
      atmosphere.visible = gasGiant || Boolean(planet.appearance.atmosphere);
      atmosphere.scale.setScalar(optics.atmosphereRadius.value);
    },
    prepareView(
      camera: OrthographicCamera | PerspectiveCamera, lights: readonly SceneLight[], perspective: boolean,
      elapsedHours: number, exposure: number, quality: number, screenRadius: number,
    ) {
      if (spin) group.quaternion.copy(spinTransform(spin, elapsedHours));
      group.updateMatrixWorld(true);
      optics.solarCount.value = lights.length;
      for (const [index, light] of lights.entries()) {
        const direction = optics.sunDirection.value[index].set(...light.position).sub(group.position);
        const distance = Math.max(direction.length(), 0.0001);
        optics.sunlight.value[index].set(...light.color).multiplyScalar(light.irradiance / (distance * distance));
        optics.solarAngularRadius.value[index] = Math.max(.0001, Math.asin(Math.min(1, light.radius / distance)));
        direction.transformDirection(camera.matrixWorldInverse);
      }
      optics.perspective.value = perspective;
      optics.exposure.value = exposure;
      optics.sampleQuality.value = Math.max(.55, quality);
      const useTable = quality < 1 && optics.atmosphereRadius.value > 1;
      if (useTable && !solarTableReady) {
        solarTable ??= createSolarTransmissionTarget();
        solarBaker.bake(solarTable, optics);
        optics.solarTransmissionTable.value = solarTable.texture;
        solarTableReady = true;
      }
      optics.useSolarTransmissionTable.value = useTable;
      optics.atmosphereMotion.value.set(
        (elapsedHours * wind) % 1,
        weatherOffset + (elapsedHours % 10) * TAU / 10,
      );
      // Subpixel weather never needs an atlas. Fade in the detail as the planet grows.
      const weatherDetail = weatherInput ? Math.min(1, Math.max(0, (screenRadius - 6) / 10)) : 0;
      optics.weatherDetail.value = weatherDetail;
      if (weatherDetail > 0 && weatherInput) {
        if (!weather) {
          weather = createAtmosphereSimulation(weatherInput.layers, weatherInput.appearance);
          optics.weatherMap.value = sceneTexture(weather.data, weather.width, weather.height);
          optics.weatherGrid.value.set(weather.width, weather.cloudRows, weather.height);
          optics.weatherRows.value = weather.layerRows;
        }
        const weatherMap = optics.weatherMap.value;
        if (weatherMap && weather.advance(elapsedHours)) weatherMap.needsUpdate = true;
      }
      optics.centerInView.value.copy(group.position).applyMatrix4(camera.matrixWorldInverse);
      transform.copy(group.matrixWorld).invert().multiply(camera.matrixWorld);
      optics.viewToBody.value.setFromMatrix4(transform);
    },
    dispose() {
      optics.weatherMap.value?.dispose();
      solarTable?.dispose();
      surfaceMaterial.dispose();
      gasDeckMaterial.dispose();
      atmosphereMaterial.dispose();
      group.removeFromParent();
    },
  };
}

export function createSystemLayer(
  renderer: WebGLRenderer, radianceScale: { value: number }, drawPanorama: (position: Vec3) => void,
  invalidate: () => void,
) {
  const canvas = renderer.domElement;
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
  orbitMaterial.color.multiplyScalar(radianceScale.value);
  selectedOrbitMaterial.color.setHex(0xcafa89).multiplyScalar(radianceScale.value);
  selectedOrbitMaterial.opacity = .75;
  const orbits = new Map<string, {
    line: LineLoop<BufferGeometry, LineBasicMaterial>;
    positionAt: (hours: number) => Vec3;
    pointsAt: (hours: number) => readonly Vec3[];
  }>();
  let orbitHours = NaN;
  function clearOrbits() {
    for (const { line } of orbits.values()) line.geometry.dispose();
    orbitGroup.clear();
    orbits.clear();
    orbitHours = NaN;
  }
  const skyScene = new Scene();
  const skyCamera = new PerspectiveCamera(48, 1, 1, 150);
  const stars = Array.from({ length: 2 }, () => createEmissiveStar(scene, skyScene, radianceScale));
  const stellarEmission = new Vector3();
  const solarBaker = createSolarTransmissionBaker(renderer);
  const blackHoleSkyScene = new Scene();
  let blackHoleSky: ReturnType<typeof createBlackHoleSky> | undefined;
  let blackHole: ReturnType<typeof createBlackHoleRenderer> | undefined;
  const restoreSky = () => {
    blackHoleSky?.invalidate();
    for (const body of bodies.values()) body.invalidateSolarTable();
  };
  canvas.addEventListener('webglcontextrestored', restoreSky);
  const geometry = new SphereGeometry(1, 80, 56);
  const smallGeometry = new SphereGeometry(1, 24, 16);
  const orthographicCamera = new OrthographicCamera();
  const perspectiveCamera = new PerspectiveCamera();
  const target = new Vector3();
  const projected = new Vector3();
  const viewFrustum = new Frustum();
  const viewProjection = new Matrix4();
  const bodyBounds = new Sphere();
  let activeCamera: OrthographicCamera | PerspectiveCamera;
  const bodies = new Map<string, ReturnType<typeof createPlanetMesh>>();
  const textures = new Map<string, {
    request: PlanetTextureRequest;
    surface: DataTexture | CubeTexture;
    ready: boolean;
  }>();
  const bodyTextures = new Map<string, string>();
  let worker: Worker | undefined;
  let workerUnavailable = false;
  let upgrading: string | undefined;
  let fallbackTimer: number | undefined;
  let lights: readonly SceneLight[] = [];
  let blackHoleModel: SpaceScene['blackHole'];
  let width = 1, height = 1;
  let preparedView: SpaceCamera | undefined;

  function finishTextureUpgrade({ key, texture }: PlanetTextureResult) {
    if (upgrading !== key) return;
    upgrading = undefined;
    const entry = textures.get(key);
    if (entry) {
      entry.surface.dispose();
      entry.surface = globeTexture(texture);
      entry.ready = true;
      for (const [id, textureKey] of bodyTextures) {
        if (textureKey === key) bodies.get(id)?.setTexture(entry.surface);
      }
    }
    invalidate();
  }

  function disableWorker() {
    worker?.terminate();
    worker = undefined;
    workerUnavailable = true;
    upgrading = undefined;
    invalidate();
  }

  function prioritizePlanetTexture(id: string) {
    const key = bodyTextures.get(id);
    const entry = key === undefined ? undefined : textures.get(key);
    if (!entry || entry.ready || upgrading === key || workerUnavailable) return;
    if (upgrading) {
      // Let the destination use the worker instead of waiting for an incidental planet.
      worker?.terminate();
      worker = undefined;
      upgrading = undefined;
    }
    startTextureUpgrade(entry.request, false);
  }

  function upgradeVisibleTexture(camera: OrthographicCamera | PerspectiveCamera) {
    if (upgrading) return;
    let request: PlanetTextureRequest | undefined;
    const focalPixels = camera.projectionMatrix.elements[5] * height * renderer.getPixelRatio() / 2;
    let largestRadius = 32;
    for (const [id, key] of bodyTextures) {
      const entry = textures.get(key)!;
      if (entry.ready) continue;
      const { position, scale } = bodies.get(id)!.group;
      const radius = scale.x;
      bodyBounds.set(position, radius);
      if (!viewFrustum.intersectsSphere(bodyBounds)) continue;
      const depth = -projected.copy(position).applyMatrix4(camera.matrixWorldInverse).z;
      const screenRadius = focalPixels * radius / (camera === perspectiveCamera ? Math.max(depth, radius) : 1);
      if (screenRadius <= largestRadius) continue;
      request = entry.request;
      largestRadius = screenRadius;
    }
    if (request) startTextureUpgrade(request, true);
  }

  function startTextureUpgrade(request: PlanetTextureRequest, allowFallback: boolean) {
    if (!workerUnavailable && !worker) {
      try {
        worker = new Worker(new URL('./planet-texture-worker.ts', import.meta.url), { type: 'module' });
        worker.addEventListener('message', ({ data }: MessageEvent<PlanetTextureResult>) => finishTextureUpgrade(data));
        worker.addEventListener('error', disableWorker);
        worker.addEventListener('messageerror', disableWorker);
      } catch {
        disableWorker();
      }
    }
    if (worker) {
      upgrading = request.key;
      worker.postMessage(request);
      return;
    }
    // Keep synchronous fallback generation off the selection path.
    if (!allowFallback) return;
    const { key, appearance } = request;
    upgrading = key;
    fallbackTimer = window.setTimeout(() => {
      finishTextureUpgrade({ key, texture: createGlobeTexture(appearance, textureWidth / 2) });
    }, 0);
  }

  function getBlackHoleSky() {
    if (!blackHoleSky) {
      blackHoleSky = createBlackHoleSky(renderer, blackHoleSkyScene, radianceScale, drawPanorama);
      blackHole = createBlackHoleRenderer(renderer, scene, blackHoleSky, radianceScale);
    }
    return blackHoleSky;
  }

  function prepareCamera(view: SpaceCamera) {
    if (view === preparedView) return activeCamera;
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
    skyCamera.quaternion.copy(camera.quaternion);
    skyCamera.fov = view.projection === 'perspective' ? view.verticalFov : 48;
    skyCamera.setViewOffset(width, height, (.5 - centerX) * width, (.5 - centerY) * height, width, height);
    skyCamera.updateMatrixWorld();
    preparedView = view;
    return camera;
  }

  return {
    prioritizePlanetTexture,
    setScene(world: SpaceScene) {
      lights = world.lights ?? [];
      blackHoleModel = world.blackHole;
      clearOrbits();
      orbitGroup.visible = false;
      for (const { bodyId, positionAt, pointsAt } of world.orbits ?? []) {
        const line = new LineLoop(new BufferGeometry(), orbitMaterial);
        orbitGroup.add(line);
        orbits.set(bodyId, { line, positionAt, pointsAt });
      }
      bodyTextures.clear();
      const inUse = new Set<string>();
      for (const planet of world.planets) {
        const { appearance } = planet;
        const layers = orderedAtmosphereLayers(appearance.atmosphere);
        const key = JSON.stringify([appearance.terrain, appearance.seed, appearance.surfaceVariant ?? 0]);
        bodyTextures.set(planet.id, key);
        inUse.add(key);
        let entry = textures.get(key);
        if (!entry) {
          const surface = globeTexture(createGlobeTexture(appearance, initialTextureWidth));
          entry = { request: { key, appearance }, surface, ready: false };
          textures.set(key, entry);
        }
        let body = bodies.get(planet.id);
        if (!body) {
          body = createPlanetMesh(geometry, radianceScale, solarBaker);
          bodies.set(planet.id, body);
          scene.add(body.group);
        }
        body.update(planet, entry.surface, layers);
      }
      for (const [id, body] of bodies) {
        if (bodyTextures.has(id)) continue;
        body.dispose();
        bodies.delete(id);
      }
      for (const [key, { surface }] of textures) {
        if (inUse.has(key)) continue;
        surface.dispose();
        textures.delete(key);
      }
    },
    resize(nextWidth: number, nextHeight: number) {
      width = nextWidth;
      height = nextHeight;
      preparedView = undefined;
    },
    setPlanetPosition(id: string, position: Vec3) {
      bodies.get(id)?.group.position.set(...position);
    },
    showOrbits(selectedId: string | undefined, opacity: number) {
      orbitGroup.visible = opacity > 0;
      if (!orbitGroup.visible) return;
      orbitMaterial.opacity = .55 * opacity;
      selectedOrbitMaterial.opacity = .75 * opacity;
      for (const [bodyId, { line }] of orbits) {
        line.material = bodyId === selectedId ? selectedOrbitMaterial : orbitMaterial;
      }
    },
    project(position: Vec3) {
      projected.set(...position).applyMatrix4(activeCamera.matrixWorldInverse);
      if (-projected.z < activeCamera.near || -projected.z > activeCamera.far) return;
      projected.applyMatrix4(activeCamera.projectionMatrix);
      return { x: (projected.x + 1) / 2, y: (1 - projected.y) / 2 };
    },
    prepareCamera,
    prepareShaders() {
      if (blackHoleModel) {
        getBlackHoleSky();
        return Promise.all([
          renderer.compileAsync(scene, perspectiveCamera),
          renderer.compileAsync(blackHoleSkyScene, skyCamera),
        ]);
      }
      return Promise.all([
        renderer.compileAsync(scene, perspectiveCamera),
        renderer.compileAsync(stars[0].mesh, perspectiveCamera, scene),
        solarBaker.prepareShaders(),
      ]);
    },
    draw(
      view: SpaceCamera, elapsedHours: number, system: Vec3, begin: (starEmission?: Vector3) => void,
      quality = 1,
    ) {
      const camera = prepareCamera(view);
      if (orbitGroup.visible && orbitHours !== elapsedHours) {
        for (const { line, positionAt, pointsAt } of orbits.values()) {
          // Keep the body's vertex at the origin in close-up views.
          line.position.set(...positionAt(elapsedHours));
          line.geometry.setFromPoints(pointsAt(elapsedHours).map(point => new Vector3(...point)));
          line.geometry.computeBoundingSphere();
        }
        orbitHours = elapsedHours;
      }
      viewFrustum.setFromProjectionMatrix(viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
      const frameLights = lights.map(light => light.positionAt ? { ...light, position: light.positionAt(elapsedHours) } : light);
      const perspective = view.projection === 'perspective';
      const exposure = view.exposure ?? 1;
      stellarEmission.set(0, 0, 0);
      let stellarCoverage = 0;
      let drawSkyStars = false;
      for (const [index, star] of stars.entries()) {
        const light = blackHoleModel ? undefined : frameLights[index];
        const bounds = star.update(light, camera, skyCamera, elapsedHours, exposure);
        if (!bounds) continue;
        const area = bounds.z * bounds.w;
        stellarEmission.addScaledVector(star.emission, area);
        stellarCoverage += area;
        drawSkyStars ||= star.mesh.parent === skyScene;
      }
      if (blackHoleModel) getBlackHoleSky().update(camera, system);
      const coversBackground = blackHole?.update(blackHoleModel, camera, elapsedHours, quality);
      if (frameLights.length) {
        const focalPixels = camera.projectionMatrix.elements[5] * height * renderer.getPixelRatio() / 2;
        for (const body of bodies.values()) {
          const { position, scale } = body.group;
          const radius = scale.x * body.atmosphereRadius;
          const visible = viewFrustum.intersectsSphere(bodyBounds.set(position, radius));
          body.group.visible = visible;
          if (visible) {
            const depth = perspective ? -projected.copy(position).applyMatrix4(camera.matrixWorldInverse).z : 1;
            const screenRadius = focalPixels * radius / (perspective ? Math.max(depth, radius) : 1);
            body.setGeometry(screenRadius < 24 ? smallGeometry : geometry);
            body.prepareView(camera, frameLights, perspective, elapsedHours, exposure, quality, screenRadius);
          }
        }
      }
      begin(stellarCoverage ? stellarEmission.multiplyScalar(1 / stellarCoverage) : undefined);
      if (blackHoleModel && !coversBackground) renderer.render(blackHoleSkyScene, skyCamera);
      else if (drawSkyStars) renderer.render(skyScene, skyCamera);
      renderer.render(scene, camera);
      upgradeVisibleTexture(camera);
    },
    dispose() {
      worker?.terminate();
      window.clearTimeout(fallbackTimer);
      for (const body of bodies.values()) body.dispose();
      for (const { surface } of textures.values()) {
        surface.dispose();
      }
      geometry.dispose();
      smallGeometry.dispose();
      clearOrbits();
      orbitMaterial.dispose();
      selectedOrbitMaterial.dispose();
      for (const star of stars) star.dispose();
      solarBaker.dispose();
      blackHole?.dispose();
      blackHoleSky?.dispose();
      canvas.removeEventListener('webglcontextrestored', restoreSky);
    },
  };
}
