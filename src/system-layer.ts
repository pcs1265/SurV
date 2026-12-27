import { applyCloudStrata } from './engine/atmosphere/cloud-strata';
import { createCloudPlayback } from './engine/atmosphere/cloud-motion-client';
import { volumeSceneLightBakeGLSL,volumeSceneDiffuseBakeGLSL } from './engine/atmosphere/gpu-renderer';
import { createVolumeResidency } from './engine/atmosphere/volume-residency';
import type { OpticalVolumeAtlas } from './engine/atmosphere/optical-atlas';
import { deckReflectance } from './cloud-climate';
import { hasDeepAtmosphere } from './air-column';
import { thermalField } from './thermal-radiance';
import { zonalFlow } from './zonal-flow';
import { FrameProjection, canUsePlanetProxy } from './render-frame';
import { atmosphereGrid, atmosphereAtlasCapacity } from './atmosphere-grid';
import { createEclipseFrame } from './eclipse';
import { createPlanetRing } from './planet-ring';
import {
  BufferGeometry, CubeTexture, CustomBlending, DataArrayTexture, DataTexture, FloatType, RGBAFormat, RedFormat, NearestFilter, Euler, Float32BufferAttribute, GLSL3, Group, HalfFloatType, LinearFilter, LinearMipmapLinearFilter, Matrix3, Matrix4, Mesh,
  OneFactor, OneMinusSrcAlphaFactor, OrthographicCamera, PerspectiveCamera, PlaneGeometry, RGFormat, RepeatWrapping,
  Scene, ShaderMaterial, Sphere, SphereGeometry, type Texture, Vector2, Vector3, Vector4, WebGLRenderer, WebGLRenderTarget, ZeroFactor,
} from 'three';
import { atmosphereBoundaries, atmosphereLayerThickness, rgbWavelengths, type AtmosphereLayer, type AtmosphereOptics, type PlanetAppearance, type SceneLight, type ScenePlanet, type SpaceCamera, type SpaceScene, type Vec3 } from './space-scene';
import { orderedAtmosphereLayers } from './atmosphere-layers';
import { createAtmosphereUpdates } from './atmosphere-updates';
import { atmosphereAtlasBakeShader, atmosphereCompositeShader, gasDeckShader, surfaceAtlasShader, vertexShader, planetProxyVertexShader, planetPassDefines, padAtmosphereLayers } from './planet-shaders';
import { terrainRelief,type createGlobeTexture } from './terrain';
import {metersPerSystemUnit} from './engine/coordinates/space-reference';
import {relativeSystemPosition} from './engine/rendering/core/view-space';
import {createTerrainPatchLayer,type ResidentTerrainPatch} from './engine/rendering/backends/webgl2/terrain-patch-layer';
import { baseTextureWidth, extraTextureBytes, maximumTextureLod, nextTextureUpgrade, planTextureLod, surfaceFootprint, textureEvictions, textureLodBudget, trimTextureBudget, type TextureDemand, type TexturePlan, type TextureUpgrade } from './planet-texture-lod';
import { validTerrain } from './terrain-cache';
import { defaultLiquidOptics, liquidF0 } from './liquid-reflection';
import { createEmissiveStar, createStellarSurfaceMap } from './emissive-star';
import { createSpinTransform } from './render-rotation';
import { createCloudNoiseTable } from './cloud-noise';
import { createAuroraIntegralTable, loadAuroraIntegralData } from './aurora-integral';
import { createTerrainHorizonBaker } from './terrain-horizon';
import { appearanceColumnKey, createAtmosphereColumnTables } from './atmosphere-column';
import { surfaceAssetKey, type createStartupAssets } from './startup-assets';
import { auInSceneUnits } from './stellar-system';
import { auroralState, magneticAxis, addWind } from './space-weather';
import { TAU } from './spherical-noise';
import type { RadiancePolicy } from './radiance-policy';
import { createBlackHoleRenderer } from './black-hole-renderer';
import { createBlackHoleSky } from './black-hole-sky';
import type { createLensedStarCatalog } from './lensed-star-catalog';
import { createSolarTransmissionBaker } from './solar-transmission';
import { createBrunetonBaker, maxScatteringShells, scatteringShellRadii, type OpticalTableResolution } from './bruneton-atmosphere';
import type { PlanetTextureRequest, PlanetTextureResult } from './planet-texture-worker';
import { createMinorLayer, minorSurfaceShaders } from './minor-layer';
import { shadowProjection } from './minor-shadow';
import type { ShaderJob } from './startup-scheduler';
import { createOrbitBatch } from './orbit-batch';
import { createGasDeckBatch, type GasDeckInstance } from './gas-deck-batch';
import { createPlanetOpticalFrame } from './planet-optical-frame';
import { transportInputKey } from './transport-cache-key';
import { selectIdleGpuEvictions, type GpuCacheEntry } from './gpu-resource-manager';
import { createGpuTaskScheduler, type GpuResourceTask } from './gpu-task-scheduler';
import { createSystemGraph } from './engine/rendering/graph/system-graph';
import { createLocalMeshLayer, type LocalAtmosphere } from './engine/rendering/backends/webgl2/local-mesh-layer';
import { createGeometryUploader } from './engine/rendering/backends/webgl2/geometry-upload';
import { createTerrainPageCache } from './engine/rendering/backends/webgl2/terrain-page-cache';
import type { SphereCaster } from './engine/rendering/core/light-transport';
import { targetRegistryFor } from './engine/rendering/resources/target-registry';

const atmosphereBakeVertex = /* glsl */ `
  varying vec3 viewPoint;
  void main() {
    viewPoint = vec3(0.0);
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;
function sceneTexture(data: Uint8Array, width: number, height: number) {
  const texture = new DataTexture(data, width, height);
  texture.wrapS = RepeatWrapping;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

type GlobeTextures = { surface: DataTexture | CubeTexture; liquid?: CubeTexture };

function globeTexture(data: ReturnType<typeof createGlobeTexture>): GlobeTextures {
  if (!data.faces) return { surface: sceneTexture(data.surface, data.width, data.height) };
  const makeCube = (faces: Uint8Array[] | Uint16Array[], liquid = false) => {
    const texture = new CubeTexture(faces.map(face => new DataTexture(face, data.size, data.size)));
    if (liquid) {
      texture.internalFormat = 'RGBA8';
      texture.unpackAlignment = 1;
    } else {
      texture.type = HalfFloatType;
      texture.internalFormat = 'RGBA16F';
    }
    texture.generateMipmaps = true;
    texture.minFilter = LinearMipmapLinearFilter;
    texture.magFilter = LinearFilter;
    texture.needsUpdate = true;
    return texture;
  };
  return { surface: makeCube(data.faces), liquid: data.liquidFaces ? makeCube(data.liquidFaces, true) : undefined };
}

function disposeGlobe({ surface, liquid }: GlobeTextures) {
  surface.dispose();
  liquid?.dispose();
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
    centerInView: { value: new Vector3() },
    planetProjection: { value: new Matrix4() },
    planetInverseProjection: { value: new Matrix4() },
    planetViewportSize: { value: new Vector2(1, 1) },
    perspective: { value: false },
    atmosphereRadius: { value: 1 },
    solarCount: { value: 0 },
    sunDirection: { value: [new Vector3(), new Vector3()] },
    bodySunDirection: { value: [new Vector3(), new Vector3()] },
    sunlight: { value: [new Vector3(), new Vector3()] },
    solarAngularRadius: { value: [.005, .005] },
    scaleHeights: { value: new Vector3() },
    molecularCoefficient: { value: new Vector3() },
    aerosolExtinction: { value: new Vector3() },
    aerosolScattering: { value: new Vector3() },
    aerosolAsymmetry: { value: new Vector3() },
    absorptionCoefficient: { value: new Vector3() },
    emission: { value: new Vector3() },
    diffuseAurora: { value: new Vector3() },
    atmosphereLayerCount: { value: 0 },
    nitrogenYield: { value: [] as number[] },
    emissionLayer: { value: new Vector2() },
    viewToBody: { value: new Matrix3() },
    weatherReady: { value: false },
    cloudDetail: { value: true },
    weatherMap: { value: null as DataTexture | null },
    weatherGrid: { value: new Vector3() },
    weatherRows: { value: [] as number[] },
    layerColors: { value: [] as Vector3[] },
    upperColors: { value: [] as Vector3[] },
    bodyToMagnetic: { value: new Matrix3() },
    viewToMagnetic: { value: new Matrix3() },
    hydrogenAuroras: { value: [] as boolean[] },
    layerParameters: { value: [] as Vector4[] },
    deckReflectance: { value: new Vector3(1, 1, 1) },
    deckWeatherRow: { value: -1 },
    flowRow: { value: -1 },
    jetWaveNumber: { value: 0 },
    thermalPower: { value: new Vector4(0,0,0,0) },
    cloudRotation: { value: new Vector2(1, 0) },
    sampleQuality: { value: 1 },
    solarTransmissionTable: { value: null as Texture | null },
    viewColumnMap: { value: null as DataTexture | null },
    scatteringAtlas: { value: null as Texture | null },
    scatteringGrid: { value: new Vector4() },
    multipleScatteringAtlas: { value: null as Texture | null },
    multipleScatteringGrid: { value: new Vector4() },
    irradianceAtlas: { value: null as Texture | null },
    irradianceGrid: { value: new Vector2() },
    scatteringEncoded: { value: false },
    scatteringShellCount: { value: 0 },
    scatteringRadii: { value: Array<number>(maxScatteringShells + 1).fill(1) },
    terrain: { value: null as DataTexture | null },
    surfaceTerrain: { value: null as CubeTexture | null },
    liquidMask: { value: null as CubeTexture | null },
    hasLiquid: { value: false },
    liquidOptics: { value: new Vector2(liquidF0(defaultLiquidOptics.refractiveIndex), defaultLiquidOptics.roughness) },
    terrainHorizonA: { value: null as CubeTexture | null },
    terrainHorizonB: { value: null as CubeTexture | null },
    terrainHorizonReady: { value: false },
    gasGiant: { value: false },
  };
}

function createPlanetMesh(
  geometry: SphereGeometry, radianceScale: { value: number }, planetGain: { value: number }, solarBaker: ReturnType<typeof createSolarTransmissionBaker>,
  renderer: WebGLRenderer, atmosphereUpdates: ReturnType<typeof createAtmosphereUpdates>,
  cloudNoise: ReturnType<typeof createCloudNoiseTable>,
  horizonBaker: ReturnType<typeof createTerrainHorizonBaker>,
  columnTables: ReturnType<typeof createAtmosphereColumnTables>,
  auroraIntegral: ReturnType<typeof createAuroraIntegralTable>,
  scatteringBaker: ReturnType<typeof createBrunetonBaker>,
  invalidate: () => void,
  drawAtlas: (material: ShaderMaterial, target: WebGLRenderTarget) => void,
) {
  const halfFloat = renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float');
  const linearVolume=renderer.extensions.has('OES_texture_float_linear');
  const volumeFilterDefines:Record<string,number>={SURV_VOLUME_LINEAR_PACKED:1,...(linearVolume?{SURV_VOLUME_LINEAR_OPTICAL:1}:{})};
  const targets = targetRegistryFor(renderer);
  const eclipses = createEclipseFrame();
  const optics = {
    ...eclipses.uniforms,
    ...opticalUniforms(),
    uExtinction:{value:null as DataArrayTexture|null},uScattering:{value:null as DataArrayTexture|null},
    uRayleigh:{value:null as DataArrayTexture|null},uParticleMoment:{value:null as DataArrayTexture|null},
    uDirectVolume:{value:null as DataArrayTexture|null},uDiffuseVolume:{value:null as DataArrayTexture|null},
    uRadii:{value:null as DataTexture|null},uSize:{value:new Int32Array(3)},uLightSize:{value:new Int32Array(3)},
    uSceneCloudDetail:{value:null as DataTexture|null},uSceneColumns:{value:null as DataArrayTexture|null},uSceneMeanCloudHeight:{value:0},
    uSceneDiffuseBase:{value:null as Texture|null},uSceneDiffusePrevious:{value:null as Texture|null},uSceneDiffuseHigherOrder:{value:false},
    uSceneDiffuse:{value:null as Texture|null},uSceneDiffuseSize:{value:new Int32Array(3)},
    uSolarFrame:{value:[new Matrix3(),new Matrix3()]},
    uSceneDirect:{value:null as Texture|null},uSceneSun:{value:[new Vector3(0,0,1),new Vector3(0,0,1)]},uSceneSunCount:{value:0},
    uCachedLight:{value:false},uTop:{value:0},uSun:{value:new Vector3(0,0,1)},uIrradiance:{value:new Vector3()},
    uViewSteps:{value:24},uLightSteps:{value:12},uMode:{value:0},
    ringTransmissionMap: { value: null as Texture | null },
    ringBounds: { value: new Vector3() },
    shadowPixelSize: { value: 0 },
    atmospherePrimaryAtlas: { value: null as Texture | null },
    atmosphereSecondaryAtlas: { value: null as Texture | null },
    atmosphereLightAtlas: { value: null as Texture | null },
    atmosphereTransmissionAtlas: { value: null as Texture | null },
    atmosphereAtlasSize: { value: new Vector3() },
    atmosphereAtlasFrame: { value: new Matrix3() },
    atmosphereAtlasEncoded: { value: !halfFloat },
    terrainPagesReady:{value:false},
    terrainBaseFaceSize:{value:0},
    terrainPageAtlas:{value:null as Texture|null},
    terrainPageLiquidAtlas:{value:null as Texture|null},
    terrainPagesHaveLiquid:{value:false},
    terrainPageTable:{value:null as Texture|null},
    radianceScale, planetGain, cloudNoiseMap: cloudNoise.map, cloudNoiseReady: cloudNoise.ready,
    auroraIntegralMap: auroraIntegral.map, auroraIntegralReady: auroraIntegral.ready,
  };
  const initialDefines = planetPassDefines([], false, false);
  const surfaceMaterial = new ShaderMaterial({
    defines: initialDefines.surface,
    uniforms: optics,
    vertexShader,
    fragmentShader: surfaceAtlasShader,
  });
  const gasDeckMaterial = new ShaderMaterial({
    uniforms: { bodyRadius: optics.bodyRadius, centerInView: optics.centerInView, perspective: optics.perspective, scaleHeights: optics.scaleHeights, planetProjection: optics.planetProjection, planetInverseProjection: optics.planetInverseProjection, planetViewportSize: optics.planetViewportSize },
    vertexShader,
    fragmentShader: gasDeckShader,
  });
  const atmosphereMaterial = new ShaderMaterial({
    defines: initialDefines.composite,
    uniforms: optics,
    vertexShader,
    fragmentShader: atmosphereCompositeShader,
    transparent: true,
    depthWrite: false,
    blending: CustomBlending,
    blendSrc: OneFactor,
    blendDst: OneMinusSrcAlphaFactor,
    blendSrcAlpha: ZeroFactor,
    blendDstAlpha: OneMinusSrcAlphaFactor,
  });
  const atlasMaterial = new ShaderMaterial({
    defines: initialDefines.bake,
    uniforms: optics, vertexShader: atmosphereBakeVertex, fragmentShader: atmosphereAtlasBakeShader,
    glslVersion: GLSL3, depthTest: false, depthWrite: false,
  });
  const volumeLightMaterial=new ShaderMaterial({
    defines:volumeFilterDefines,uniforms:optics,vertexShader:atmosphereBakeVertex,fragmentShader:volumeSceneLightBakeGLSL,
    glslVersion:GLSL3,depthTest:false,depthWrite:false,
  });
  const volumeDiffuseMaterial=new ShaderMaterial({
    defines:volumeFilterDefines,uniforms:optics,vertexShader:atmosphereBakeVertex,fragmentShader:volumeSceneDiffuseBakeGLSL,
    glslVersion:GLSL3,depthTest:false,depthWrite:false,
  });
  let volumeDiffuseTarget:WebGLRenderTarget|undefined;
  let volumeDiffuseScratch:WebGLRenderTarget|undefined,volumeDiffuseExtra:WebGLRenderTarget|undefined;
  let volumeLightTarget:WebGLRenderTarget|undefined;
  let volumeLightKey:string|undefined;
  let bakedVolumeSun:Vector3[]=[];
  const lightAngleTolerance=.25;
  let atlas: WebGLRenderTarget | undefined;
  let atlasKey: string | undefined;
  const atlasForward = new Vector3(), atlasRight = new Vector3(), atlasUp = new Vector3();
  function proxyMaterial(material: ShaderMaterial) {
    const proxy = material.clone();
    proxy.uniforms = material.uniforms;
    proxy.defines = { ...material.defines, PLANET_PROXY: 1 };
    proxy.vertexShader = planetProxyVertexShader;
    return proxy;
  }
  const proxySurface = proxyMaterial(surfaceMaterial);
  const proxyGasDeck = proxyMaterial(gasDeckMaterial);
  const proxyAtmosphere = proxyMaterial(atmosphereMaterial);
  let usingProxy = false;
  const atmosphere = new Mesh<BufferGeometry, ShaderMaterial>(geometry, atmosphereMaterial);
  const surface = new Mesh<BufferGeometry, ShaderMaterial>(geometry, surfaceMaterial);
  const group = new Group();
  let ring: ReturnType<typeof createPlanetRing> | undefined;
  group.add(surface, atmosphere);
  const patchLayer=createTerrainPatchLayer(group,optics,surfaceMaterial);
  let patchEligible=false;
  const rotation = new Euler();
  const opticalFrame = createPlanetOpticalFrame();
  let lastSpinHours = NaN;
  const spinTransform = createSpinTransform();
  let spin: ScenePlanet['spin'];
  let wind = 0;
  let hasCloudLayers = false;
  let hasAuroraLayers = false;
  let auroraActive = false;
  let lastWeatherHours = NaN;
  let magnetic: AtmosphereOptics['weather'];
  let emissionLayers: readonly AtmosphereLayer[] = [];
  let weather: ReturnType<ReturnType<typeof createAtmosphereUpdates>['create']> | undefined;
  let solarTable: ReturnType<typeof solarBaker.acquire> | undefined;
  let solarKey = '';
  let scatteringKey = '';
  let scatteringRadii: number[] = [];
  let scattering: ReturnType<typeof scatteringBaker.acquire> | undefined;
  function releaseScattering() {
    scattering?.release(); scattering = undefined; scatteringKey = '';
    optics.scatteringAtlas.value = optics.multipleScatteringAtlas.value = optics.irradianceAtlas.value = null; optics.scatteringShellCount.value = 0;
  }
  let columnKey = '';
  let columnReady: Promise<unknown> = Promise.resolve();
  let viewColumn: ReturnType<typeof columnTables.acquire> | undefined;
  let horizon: ReturnType<typeof horizonBaker.create> | undefined;
  let horizonRequested = false;

  function releaseHorizon() {
    horizonRequested = false;
    horizon?.dispose();
    horizon = undefined;
    optics.terrainHorizonA.value = optics.terrainHorizonB.value = null;
    optics.terrainHorizonReady.value = false;
  }

  function releaseAtlas() {
    if (atlas) targets.release(atlas);
    atlas = undefined;
    atlasKey = undefined;
    optics.atmosphereLightAtlas.value = optics.atmosphereTransmissionAtlas.value = null;
    optics.atmospherePrimaryAtlas.value = optics.atmosphereSecondaryAtlas.value = null;
  }

  let volumeSnapshot:OpticalVolumeAtlas|undefined;
  let playback:ReturnType<typeof createCloudPlayback>|undefined;
  function releaseVolume(){
    playback?.dispose();playback=undefined;
    optics.uSceneCloudDetail.value?.dispose();optics.uSceneCloudDetail.value=null;
    optics.uSceneColumns.value?.dispose();optics.uSceneColumns.value=null;
    if(volumeLightTarget)targets.release(volumeLightTarget);
    for(const target of [volumeDiffuseTarget,volumeDiffuseScratch,volumeDiffuseExtra])if(target)targets.release(target);
    volumeDiffuseTarget=volumeDiffuseScratch=volumeDiffuseExtra=undefined;
    optics.uSceneDiffuse.value=optics.uSceneDiffuseBase.value=optics.uSceneDiffusePrevious.value=null;
    optics.uSceneDiffuseHigherOrder.value=false;
    volumeLightTarget=undefined;volumeLightKey=undefined;bakedVolumeSun=[];optics.uSceneDirect.value=null;
    for(const u of [optics.uExtinction,optics.uScattering,optics.uRayleigh,optics.uParticleMoment,optics.uRadii]){
      u.value?.dispose();u.value=null;
    }
    optics.uDirectVolume.value=optics.uDiffuseVolume.value=null;
    volumeSnapshot=undefined;
  }
  function installVolume(a:OpticalVolumeAtlas){
    const gl=renderer.getContext() as WebGL2RenderingContext;
    if(a.radii[a.depth-1]<2e-6||a.depth>gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS)||
      Math.max(a.width,a.height,2*Math.min(a.height,25)*a.depth)>renderer.capabilities.maxTextureSize)throw new RangeError('Volume exceeds GPU limits');
    const array=(data:Float32Array)=>{
      const t=new DataArrayTexture(data,a.width,a.height,a.depth);
      t.type=FloatType;t.format=RGBAFormat;t.minFilter=t.magFilter=linearVolume?LinearFilter:NearestFilter;
      t.wrapS=RepeatWrapping;
      t.generateMipmaps=false;t.needsUpdate=true;return t;
    };
    optics.uExtinction.value=array(a.extinction);optics.uScattering.value=array(a.scattering);
    optics.uRayleigh.value=array(a.rayleighScattering);optics.uParticleMoment.value=array(a.particleMoment);
    optics.uDirectVolume.value=optics.uDiffuseVolume.value=optics.uExtinction.value;
    const radii=new DataTexture(a.radii,a.depth,1,RedFormat,FloatType);
    radii.minFilter=radii.magFilter=NearestFilter;radii.needsUpdate=true;optics.uRadii.value=radii;
    optics.uSize.value.set([a.width,a.height,a.depth]);optics.uLightSize.value.set(optics.uSize.value);
    if(a.cloudDetail){
      const detail=new DataTexture(a.cloudDetail.data,a.cloudDetail.width,a.cloudDetail.height,RedFormat,FloatType);
      detail.minFilter=detail.magFilter=linearVolume?LinearFilter:NearestFilter;
      detail.wrapS=RepeatWrapping;detail.needsUpdate=true;optics.uSceneCloudDetail.value=detail;
    }
    const columnClosure=!!a.cloudDetail&&!!a.verticalColumns&&a.radii[a.depth-1]<.06;
    if(columnClosure)optics.uSceneColumns.value=array(a.verticalColumns!);
    optics.uSceneMeanCloudHeight.value=a.meanCloudHeight??0;
    const filterDefines={...volumeFilterDefines,...(a.cloudDetail?{SURV_VOLUME_DENSITY_DETAIL:1}:{}),...(columnClosure?{SURV_VOLUME_COLUMN_CLOSURE:1}:{})};
    volumeLightMaterial.defines=filterDefines;volumeLightMaterial.needsUpdate=true;
    volumeDiffuseMaterial.defines=filterDefines;volumeDiffuseMaterial.needsUpdate=true;
    optics.uTop.value=a.radii[a.depth-1];volumeSnapshot=a;
  }

  function releaseGraphics(preserveColumn = false) {
    releaseVolume();
    patchLayer.clear();
    ring?.dispose();
    ring = undefined;
    optics.ringTransmissionMap.value = null;
    optics.ringBounds.value.setScalar(0);
    releaseHorizon();
    releaseScattering();
    optics.weatherMap.value?.dispose();
    solarTable?.release();
    solarTable = undefined;
    solarKey = '';
    optics.solarTransmissionTable.value = null;
    if (preserveColumn) {
      optics.viewColumnMap.value?.dispose();
    } else {
      viewColumn?.release();
      viewColumn = undefined;
      columnKey = '';
      optics.viewColumnMap.value = null;
      columnReady = Promise.resolve();
    }
    surfaceMaterial.dispose();
    gasDeckMaterial.dispose();
    atmosphereMaterial.dispose();
    proxySurface.dispose();
    proxyGasDeck.dispose();
    proxyAtmosphere.dispose();
    atlasMaterial.dispose();
    volumeLightMaterial.dispose();
    volumeDiffuseMaterial.dispose();
    releaseAtlas();
  }

  function prepareOpticalResources() {
    if(volumeSnapshot){
      // The atlas consumer only requires a nonzero transport-ready flag.
      // No legacy scattering/solar/column tables are used by this variant.
      optics.scatteringShellCount.value=1;
      for(const t of [optics.uExtinction.value,optics.uScattering.value,optics.uRayleigh.value,optics.uParticleMoment.value,optics.uRadii.value,optics.uSceneCloudDetail.value,optics.uSceneColumns.value,optics.surfaceTerrain.value,optics.liquidMask.value])if(t)renderer.initTexture(t);
      return;
    }
    if (optics.atmosphereRadius.value > 1 && !solarTable) {
      solarTable = solarBaker.acquire(optics);
      solarKey = solarBaker.key(optics);
      optics.solarTransmissionTable.value = solarTable.texture;
    }
    if (scatteringRadii.length > 1 && !scattering) {
      scattering = scatteringBaker.acquire(optics, scatteringRadii);
      scatteringKey = scatteringBaker.key(optics, scatteringRadii);
      optics.scatteringAtlas.value = scattering.texture;
      optics.scatteringGrid.value.copy(scattering.grid);
      optics.multipleScatteringAtlas.value = scattering.multiple;
      optics.multipleScatteringGrid.value.copy(scattering.multiGrid);
      optics.irradianceAtlas.value = scattering.irradiance;
      optics.irradianceGrid.value.setScalar(scattering.irradianceSize);
      optics.scatteringEncoded.value = scattering.encoded;
      optics.scatteringShellCount.value = scatteringRadii.length - 1;
      optics.scatteringRadii.value.fill(scatteringRadii.at(-1)!);
      scatteringRadii.forEach((radius, i) => optics.scatteringRadii.value[i] = radius);
    }
    for (const texture of [optics.viewColumnMap.value, optics.terrain.value, optics.surfaceTerrain.value, optics.liquidMask.value]) {
      if (texture) renderer.initTexture(texture);
    }
  }

  function setTexture({ surface: texture, liquid }: GlobeTextures) {
    if (optics.surfaceTerrain.value !== texture) releaseHorizon();
    optics.terrain.value = texture instanceof DataTexture ? texture : null;
    optics.surfaceTerrain.value = texture instanceof CubeTexture ? texture : null;
    optics.terrainBaseFaceSize.value=(optics.surfaceTerrain.value?.images[0] as DataTexture|undefined)?.image.width??0;
    optics.liquidMask.value = liquid ?? null;
    optics.hasLiquid.value = Boolean(liquid);
  }

  return {
    group,
    get atlasBytes() { return atlas ? atlas.width * atlas.height * 4 * (halfFloat ? 8 : 4) : 0; },
    get horizonBytes() { return horizon ? horizon.size * horizon.size * 6 * 2 * 4 : 0; },
    releaseAtlas,
    releaseHorizon,
    centerInView: optics.centerInView.value,
    get ringRadius() { return ring?.outer ?? 0; },
    textureViewDirection(perspective:boolean):Vec3 {
      const direction=perspective?optics.centerInView.value.clone().negate():new Vector3(0,0,1);
      direction.applyMatrix3(optics.viewToBody.value).normalize();
      // Match surfaceTextureDirection in the existing surface shader.
      return [direction.z,-direction.y,direction.x];
    },
    get atmosphereRadius() { return optics.atmosphereRadius.value; },
    get patchEligible(){return patchEligible;},
    get geometryRadius(){return patchLayer.count?1+terrainRelief.heightScale:1;},
    setTerrainPatches(patches:readonly ResidentTerrainPatch[]){patchLayer.set(patchEligible?patches:[]);},
    sweepTerrainBodyFixed(from:Vec3,to:Vec3){return patchLayer.sweep(from,to);},
    terrainContact(position:Vec3,offsetMeters:Vec3){
      const center:Vec3=[group.position.x,group.position.y,group.position.z];
      const point=new Vector3(...relativeSystemPosition(position,center,offsetMeters)).multiplyScalar(metersPerSystemUnit)
        .applyQuaternion(group.quaternion.clone().invert());
      const hit=patchLayer.contact([point.x,point.y,point.z]);
      if(!hit)return;
      const normal=new Vector3(...hit.normal).applyQuaternion(group.quaternion);
      // Preserve the system anchor and metric offset rather than adding a
      // small local position to a distant astronomical coordinate.
      const offset=new Vector3(...hit.pointMeters).applyQuaternion(group.quaternion);
      return {...hit,position:center,offsetMeters:[offset.x,offset.y,offset.z] as Vec3,
        worldNormal:[normal.x,normal.y,normal.z] as Vec3};
    },
    get localAtmosphere(): LocalAtmosphere | undefined {
      return !volumeSnapshot && !optics.gasGiant.value && optics.scatteringShellCount.value>0 && optics.viewColumnMap.value
        ? {uniforms:optics,defines:atlasMaterial.defines} : undefined;
    },
    get gasDeckInstance(): GasDeckInstance | undefined {
      return usingProxy && optics.gasGiant.value
        ? { center: optics.centerInView.value, radius: optics.bodyRadius.value, scaleHeight: optics.scaleHeights.value.x }
        : undefined;
    },
    setDeckBatched(batched: boolean) { surface.visible = !batched; },
    releaseGraphics,
    get columnReady() { return columnReady; },
    prepareOpticalResources,
    get horizonPending() { return horizonRequested && !horizon?.ready; },
    bakeHorizonFace() {
      const terrain = optics.surfaceTerrain.value;
      if (!terrain || !horizonRequested || horizon?.ready) return false;
      const size = (terrain.images[0] as DataTexture | undefined)?.image.width ?? 0;
      horizon ??= horizonBaker.create(terrain, size);
      horizon.bakeNextFace();
      return horizon.ready;
    },
    async prepareHorizon(run: (work: () => void) => Promise<void>) {
      const terrain = optics.surfaceTerrain.value;
      const size = (terrain?.images[0] as DataTexture | undefined)?.image.width ?? 0;
      if (!terrain || size < 128 || renderer.capabilities.maxCubemapSize < 128) return;
      await run(() => { horizon ??= horizonBaker.create(terrain, size); });
      while (horizon && !horizon.ready) await run(() => { horizon?.bakeNextFace(); });
    },
    setGeometry(next: BufferGeometry, proxy = false) {
      if (surface.geometry === next && usingProxy === proxy) return;
      usingProxy = proxy;
      surface.geometry = atmosphere.geometry = next;
      surface.frustumCulled = atmosphere.frustumCulled = !proxy;
      surface.material = optics.gasGiant.value
        ? (proxy ? proxyGasDeck : gasDeckMaterial) : (proxy ? proxySurface : surfaceMaterial);
      atmosphere.material = proxy ? proxyAtmosphere : atmosphereMaterial;
    },
    setTexture,
    setTerrainPages(pages:ReturnType<typeof createTerrainPageCache>['textures']){
      optics.terrainPagesReady.value=Boolean(pages);
      optics.terrainPageAtlas.value=pages?.atlas??null;
      optics.terrainPageLiquidAtlas.value=pages?.liquidAtlas??null;
      optics.terrainPagesHaveLiquid.value=Boolean(pages?.liquidAtlas);
      optics.terrainPageTable.value=pages?.pages??null;
    },
    update(planet: ScenePlanet, texture: GlobeTextures, layers: readonly AtmosphereLayer[],virtualTerrain=false,preparedVolume?:OpticalVolumeAtlas, pending=false) {
      atlasKey = undefined;
      const previouslyVolume=!!volumeSnapshot;
      releaseVolume();
      if(previouslyVolume)optics.scatteringShellCount.value=0;
      if(preparedVolume){
        try{
          installVolume(preparedVolume);
          const {physical,seed}=planet.appearance;
          const texture=optics.uSceneCloudDetail.value;
          const density=preparedVolume.cloudDetail;
          if(texture&&density&&physical&&preparedVolume.motion){
            playback=createCloudPlayback(preparedVolume.motion,physical,seed,frame=>{
              if(frame.layers){
                applyCloudStrata(preparedVolume,frame.layers);
                optics.uSceneMeanCloudHeight.value=preparedVolume.meanCloudHeight??0;
                for(const field of [optics.uExtinction,optics.uScattering,optics.uRayleigh,optics.uParticleMoment,optics.uSceneColumns]){
                  if(field.value)field.value.needsUpdate=true;
                }
              }
              if(frame.boundary&&preparedVolume.boundary&&optics.weatherMap.value){
                preparedVolume.boundary.data.set(frame.boundary.data);
                optics.weatherMap.value.needsUpdate=true;
              }
              density.data.set(frame.data);
              texture.needsUpdate=true;
              volumeLightKey=undefined;
              invalidate();
            });
          }
        }
        catch(error){releaseVolume();console.warn('Volume GPU unavailable; using stable renderer for '+planet.id,error);}
      }
      // Display the lower boundary during preparation without starting a
      // second weather simulation or allocating unrelated optical tables.
      const physicalVolume=pending||volumeSnapshot!==undefined;
      if(physicalVolume)layers=[];
      patchLayer.clear();
      patchEligible=virtualTerrain&&planet.appearance.terrain!=='gas'&&planet.appearance.terrain!=='ocean'&&!planet.ring&&!planet.appearance.atmosphere;
      ring?.dispose();
      ring = planet.ring && createPlanetRing(planet.ring, optics);
      optics.ringTransmissionMap.value = ring?.transmission ?? null;
      if (ring) {
        optics.ringBounds.value.copy(ring.bounds);
        group.add(ring.mesh);
      } else optics.ringBounds.value.setScalar(0);
      group.visible = true;
      hasCloudLayers = layers.some(layer => layer.kind === 'cloud');
      hasAuroraLayers = layers.some(layer => layer.kind === 'aurora');
      emissionLayers = layers;
      magnetic = physicalVolume?undefined:planet.appearance.atmosphere?.weather;
      lastWeatherHours = NaN;
      auroraActive = hasAuroraLayers;
      optics.diffuseAurora.value.setScalar(0);
      group.position.set(...planet.position);
      group.scale.setScalar(planet.radius);
      const angles: Vec3 = planet.rotation ?? [0, 0, 0];
      group.setRotationFromEuler(rotation.set(...angles));
      spin = planet.spin;
      lastSpinHours = NaN;
      opticalFrame.reset();
      optics.bodyRadius.value = planet.radius;
      setTexture(texture);
      const liquid = planet.appearance.liquidOptics ?? defaultLiquidOptics;
      optics.liquidOptics.value.set(liquidF0(Math.max(1, liquid.refractiveIndex)), Math.max(.02, liquid.roughness));
      const gasBoundary=physicalVolume&&planet.appearance.terrain==='gas';
      const gasGiant = !gasBoundary&&planet.appearance.terrain === 'gas';
      const seed = planet.appearance.seed;
      optics.thermalPower.value.set(...thermalField(planet.appearance.physical));
      const flow = planet.appearance.physical && zonalFlow(planet.appearance.physical);
      wind = flow?.drift ?? .012;
      optics.jetWaveNumber.value = flow?.waveNumber ?? 10;
      optics.deckWeatherRow.value = -1;
      optics.weatherMap.value?.dispose();
      weather?.dispose();
      optics.weatherMap.value = null;
      optics.weatherReady.value = false;
      if(gasBoundary&&volumeSnapshot?.boundary){
        const {data,width,height}=volumeSnapshot.boundary;
        const map=new DataTexture(data,width,height,RGBAFormat,HalfFloatType);
        map.wrapS=RepeatWrapping;
        map.minFilter=map.magFilter=LinearFilter;
        map.needsUpdate=true;
        optics.weatherMap.value=map;
        optics.weatherGrid.value.set(width,height,height);
        optics.weatherReady.value=true;
      }
      optics.atmosphereLayerCount.value = layers.length;
      optics.weatherRows.value = padAtmosphereLayers(layers.map(() => 0), () => 0);
      weather = !physicalVolume&&(layers.length || hasDeepAtmosphere(planet.appearance)) ? atmosphereUpdates.create({ layers, appearance: planet.appearance }, atlas => {
        if (optics.weatherMap.value && optics.weatherMap.value.image.width === atlas.width
          && optics.weatherMap.value.image.height === atlas.height) {
          optics.weatherMap.value.image.data = atlas.data;
          optics.weatherMap.value.needsUpdate = true;
        } else {
          optics.weatherMap.value?.dispose();
          optics.flowRow.value = atlas.flowRow;
          optics.weatherMap.value = sceneTexture(atlas.data, atlas.width, atlas.height);
          optics.weatherGrid.value.set(atlas.width, atlas.cloudRows, atlas.height);
          optics.weatherRows.value = padAtmosphereLayers(atlas.layerRows, () => 0);
          optics.deckWeatherRow.value = atlas.deckRow;
          optics.weatherReady.value = true;
        }
      }) : undefined;
      optics.gasGiant.value = gasGiant;
      if (gasGiant) optics.deckReflectance.value.set(...deckReflectance(layers));
      else if(gasBoundary)optics.deckReflectance.value.setScalar(1);
      // The unit sphere covers the smaller cloud deck even at low tessellation.
      surface.material = gasGiant ? (usingProxy ? proxyGasDeck : gasDeckMaterial)
        : (usingProxy ? proxySurface : surfaceMaterial);
      setOptics(optics, physicalVolume?undefined:planet.appearance.atmosphere);
      if(volumeSnapshot){optics.atmosphereRadius.value=1+optics.uTop.value;releaseScattering();}
      optics.layerColors.value = padAtmosphereLayers(layers.map(layer => new Vector3(...layer.color)), () => new Vector3());
      optics.upperColors.value = padAtmosphereLayers(layers.map(layer => new Vector3(...(layer.kind === 'aurora' ? layer.upperColor ?? layer.color : layer.color))), () => new Vector3());
      optics.hydrogenAuroras.value = padAtmosphereLayers(layers.map(layer => layer.kind === 'aurora' && layer.spectrum === 'hydrogen'), () => false);
      optics.nitrogenYield.value = padAtmosphereLayers(layers.map(layer => layer.kind === 'aurora' ? layer.nitrogen ?? 1 : 0), () => 0);
      const { tilt, azimuth } = magneticAxis(seed);
      optics.bodyToMagnetic.value.setFromMatrix4(new Matrix4().makeRotationFromEuler(new Euler(tilt, azimuth, 0, 'YXZ'))).transpose();
      const boundaries = physicalVolume?[]:atmosphereBoundaries(planet.appearance.atmosphere);
      optics.layerParameters.value = padAtmosphereLayers(layers.map(layer => {
        const base = 1 + layer.altitude;
        const thickness = atmosphereLayerThickness(layer);
        return layer.kind === 'aurora'
          ? new Vector4(base, layer.latitude, layer.intensity, thickness)
          : new Vector4(base, -1, layer.opacity, thickness);
      }), () => new Vector4());
      if (boundaries.length) optics.atmosphereRadius.value = Math.max(optics.atmosphereRadius.value, ...boundaries);
      // Density-only boundaries are baked into the source integral, not
      // iterated on screen. Split only at dynamic media / emission boundaries.
      const dynamicBoundaries = layers.flatMap(layer => [1 + layer.altitude, 1 + layer.altitude + atmosphereLayerThickness(layer)]);
      const glow = physicalVolume?undefined:planet.appearance.atmosphere?.airglow;
      if (glow) dynamicBoundaries.push(1 + glow.altitude - 2 * glow.width, 1 + glow.altitude + 2 * glow.width);
      scatteringRadii = !volumeSnapshot && optics.atmosphereRadius.value > 1 ? scatteringShellRadii(optics.atmosphereRadius.value, optics.scaleHeights.value.x, gasGiant, dynamicBoundaries) : [];
      if (scattering && scatteringKey !== scatteringBaker.key(optics, scatteringRadii)) releaseScattering();
      if (solarTable && (volumeSnapshot || solarKey !== solarBaker.key(optics))) {
        solarTable.release();
        solarTable = undefined;
        solarKey = '';
        optics.solarTransmissionTable.value = null;
      }
      const nextColumnKey = volumeSnapshot?'physical-volume':columnTables.key(optics);
      if (nextColumnKey !== columnKey) {
        viewColumn?.release();
        viewColumn = !volumeSnapshot && optics.atmosphereRadius.value > 1 ? columnTables.acquire(optics) : undefined;
        optics.viewColumnMap.value = null;
        const acquired = viewColumn;
        columnReady = acquired ? acquired.ready.then(texture => {
          if (viewColumn === acquired) optics.viewColumnMap.value = texture;
        }) : Promise.resolve();
        columnKey = nextColumnKey;
      }
      const defines = planetPassDefines(layers, gasGiant, !volumeSnapshot && optics.atmosphereRadius.value > 1, !volumeSnapshot && Boolean(magnetic?.diffuseEmission));
      if(volumeSnapshot){defines.surface.SURV_VOLUME_TRANSPORT=1;defines.bake.SURV_VOLUME_TRANSPORT=1;
        defines.surface.SURV_VOLUME_SCENE_CACHE=1;defines.bake.SURV_VOLUME_SCENE_CACHE=1;
        defines.surface.SURV_VOLUME_SCENE_DIFFUSE=1;defines.bake.SURV_VOLUME_SCENE_DIFFUSE=1;
        Object.assign(defines.surface,volumeFilterDefines);Object.assign(defines.bake,volumeFilterDefines);
        if(volumeSnapshot.cloudDetail){defines.surface.SURV_VOLUME_DENSITY_DETAIL=1;defines.bake.SURV_VOLUME_DENSITY_DETAIL=1;}
        if(optics.uSceneColumns.value){defines.surface.SURV_VOLUME_COLUMN_CLOSURE=1;defines.bake.SURV_VOLUME_COLUMN_CLOSURE=1;}}
      if(gasBoundary)defines.surface.SURV_VOLUME_GAS_BOUNDARY=1;
      function updateDefines(material: ShaderMaterial, next: Record<string, number>) {
        if (JSON.stringify(material.defines) === JSON.stringify(next)) return;
        material.defines = next;
        material.needsUpdate = true;
      }
      const surfaceDefines=virtualTerrain&&!gasGiant&&!gasBoundary?{...defines.surface,VIRTUAL_TERRAIN_COLOR:1}:defines.surface;
      updateDefines(surfaceMaterial, surfaceDefines);
      updateDefines(proxySurface, { ...surfaceDefines, PLANET_PROXY: 1 });
      optics.terrainPagesReady.value=false;
      optics.terrainPageAtlas.value=optics.terrainPageTable.value=optics.terrainPageLiquidAtlas.value=null;
      optics.terrainPagesHaveLiquid.value=false;
      updateDefines(atmosphereMaterial, defines.composite);
      updateDefines(proxyAtmosphere, { ...defines.composite, PLANET_PROXY: 1 });
      updateDefines(atlasMaterial, defines.bake);
      atmosphere.visible = optics.atmosphereRadius.value > 1;
      atmosphere.scale.setScalar(optics.atmosphereRadius.value);
    },
    prepareView(
      camera: OrthographicCamera | PerspectiveCamera, lights: readonly SceneLight[], perspective: boolean,
      elapsedHours: number, quality: number, screenRadius: number, cloudDetail: boolean,
      constrained: boolean,
      cameraToWorld: Matrix3, viewport: Vector2,
      version: number, bodies: Iterable<{ group: Group }>,
    ) {
      if(screenRadius>=1)playback?.advance(elapsedHours);
      if (spin && lastSpinHours !== elapsedHours) {
        group.quaternion.copy(spinTransform(spin, elapsedHours));
        lastSpinHours = elapsedHours;
      }
      const pixels = screenRadius / optics.atmosphereRadius.value;
      optics.shadowPixelSize.value = 1 / Math.max(1, pixels);
      ring?.prepare(pixels);
      eclipses.update(version, group, Math.max(optics.atmosphereRadius.value, ring?.outer ?? 0), lights, bodies);
      opticalFrame.update(group, camera, cameraToWorld, lights, optics);
      optics.perspective.value = perspective;
      if (usingProxy) {
        optics.planetProjection.value.copy(camera.projectionMatrix);
        optics.planetInverseProjection.value.copy(camera.projectionMatrixInverse);
        optics.planetViewportSize.value.copy(viewport);
      }
      optics.sampleQuality.value = Math.min(1, Math.max(.55, quality));
      optics.cloudDetail.value = cloudDetail;
      const terrain = optics.surfaceTerrain.value;
      // Small preview textures and constrained devices retain direct tracing.
      const faceSize = (terrain?.images[0] as DataTexture | undefined)?.image.width ?? 0;
      const useHorizon = !constrained && screenRadius >= 96 && faceSize >= 128
        && renderer.capabilities.maxCubemapSize >= 128 && lights.length > 0;
      horizonRequested = useHorizon && Boolean(terrain);
      if (useHorizon && horizon?.ready) {
        optics.terrainHorizonA.value = horizon.a;
        optics.terrainHorizonB.value = horizon.b;
      }
      // Do not fall back to a long per-pixel terrain march when the planet
      // fills the screen; the baked horizon remains an approximate shadow.
      optics.terrainHorizonReady.value = useHorizon && Boolean(horizon?.ready);
      if (cloudDetail && hasCloudLayers && optics.weatherReady.value) cloudNoise.bake();
      if (magnetic && elapsedHours !== lastWeatherHours) {
        lastWeatherHours = elapsedHours;
        const { x, y, z } = group.position;
        const flux = { pressure: 0, coupled: 0, transient: 0 };
        for (const light of lights) {
          if (!light.wind) continue;
          const [a, b, c] = light.position;
          addWind(flux, light.wind, Math.hypot(x - a, y - b, z - c) / auInSceneUnits, elapsedHours);
        }
        const state = auroralState(magnetic, flux);
        if (magnetic.diffuseEmission) {
          optics.diffuseAurora.value.set(...magnetic.diffuseEmission).multiplyScalar(state.diffuse);
        }
        auroraActive = false;
        for (let i = 0; i < emissionLayers.length; i++) {
          const layer = emissionLayers[i];
          if (layer.kind !== 'aurora') continue;
          const parameters = optics.layerParameters.value[i];
          if (layer.peakIntensity !== undefined) {
            parameters.y = state.latitude;
            parameters.z = state.strength * layer.peakIntensity;
          }
          auroraActive ||= parameters.z > 0;
        }
      }
      if (auroraActive && optics.weatherReady.value) auroraIntegral.prepare();
      const cloudAngle = (elapsedHours * wind) % 1 * TAU;
      optics.cloudRotation.value.set(Math.cos(cloudAngle), Math.sin(cloudAngle));
      // Skip simulation updates for subpixel planets. An existing atlas keeps
      // rendering at full strength as the planet moves farther from the camera.
      if (screenRadius >= 1 && (hasCloudLayers || optics.gasGiant.value || auroraActive)) weather?.advance(elapsedHours, auroraActive, screenRadius);
      if (hasAuroraLayers) optics.viewToMagnetic.value.multiplyMatrices(optics.bodyToMagnetic.value, optics.viewToBody.value);
      for (let source = 0; source < lights.length; source++) {
        optics.bodySunDirection.value[source].copy(optics.sunDirection.value[source])
          .applyMatrix3(optics.viewToBody.value).normalize();
      }
      if(volumeSnapshot){
        // The same solar grid and integration accuracy for all input devices.
        optics.uLightSize.value.set([48,25,volumeSnapshot.depth]);
        optics.uSceneDiffuseSize.value.set([24,13,volumeSnapshot.depth]);
        optics.uViewSteps.value=24;
        optics.uLightSteps.value=16;
        optics.uSceneSunCount.value=Math.min(2,lights.length);
        for(let source=0;source<optics.uSceneSunCount.value;source++)optics.uSceneSun.value[source].copy(optics.bodySunDirection.value[source]);
        optics.uSun.value.copy(optics.bodySunDirection.value[0]);
        // Production sunlight is Lambert-normalized irradiance.
        optics.uIrradiance.value.copy(optics.sunlight.value[0]).multiplyScalar(Math.PI);
      }
      if (optics.scatteringShellCount.value > 0) {
        const { angular, disk, limb } = atmosphereGrid(screenRadius, optics.sampleQuality.value,volumeSnapshot?768:1536);
        atlas ??= new WebGLRenderTarget(1, 1, {
          count: 4, depthBuffer: false, wrapS: RepeatWrapping, minFilter: LinearFilter, magFilter: LinearFilter,
          ...(halfFloat ? { type: HalfFloatType } : {}),
        });
        optics.atmosphereAtlasSize.value.set(angular, disk, limb);
        if (perspective) atlasForward.copy(optics.centerInView.value).normalize();
        else atlasForward.set(0, 0, -1);
        if (Math.abs(atlasForward.y) < .99) atlasUp.set(0, 1, 0);
        else atlasUp.set(0, 0, 1);
        atlasRight.crossVectors(atlasForward, atlasUp).normalize();
        atlasUp.crossVectors(atlasRight, atlasForward);
        optics.atmosphereAtlasFrame.value.set(
          atlasRight.x, atlasUp.x, atlasForward.x,
          atlasRight.y, atlasUp.y, atlasForward.y,
          atlasRight.z, atlasUp.z, atlasForward.z,
        );
        const rows = disk + limb;
        // Preserve the exact integration grid and only grow/shrink backing
        // storage at capacity boundaries. Three.js uses target.viewport when
        // binding the target, so unused storage never runs the bake shader.
        const capacityWidth = atmosphereAtlasCapacity(atlas.width, angular, 1536);
        const capacityHeight = atmosphereAtlasCapacity(atlas.height, rows, 352);
        if (atlas.width !== capacityWidth || atlas.height !== capacityHeight) atlas.setSize(capacityWidth, capacityHeight);
        atlas.viewport.set(0, 0, angular, rows);
        optics.atmosphereLightAtlas.value = atlas.textures[0];
        optics.atmosphereTransmissionAtlas.value = atlas.textures[1];
        optics.atmospherePrimaryAtlas.value = atlas.textures[2];
        optics.atmosphereSecondaryAtlas.value = atlas.textures[3];
      }
    },
    bakeTransport() {
      if (!atlas || optics.scatteringShellCount.value <= 0) return;
      if(volumeSnapshot){
        const [lightWidth,lightHeight,depth]=optics.uLightSize.value;
        // Packed rows are addressed by actual stellar source index.
        // Keep one valid black slice for starless scenes.
        const sources=Math.max(1,optics.uSceneSunCount.value);
        const height=lightHeight*depth*sources;
        volumeLightTarget??=new WebGLRenderTarget(lightWidth,height,{
          depthBuffer:false,minFilter:LinearFilter,magFilter:LinearFilter,wrapS:RepeatWrapping,
          ...(halfFloat?{type:HalfFloatType}:{})
        });
        if(volumeLightTarget.width!==lightWidth||volumeLightTarget.height!==height){
          volumeLightTarget.setSize(lightWidth,height);volumeLightKey=undefined;
        }
        const [diffuseWidth,diffuseHeight,diffuseDepth]=optics.uSceneDiffuseSize.value;
        const diffuseRows=diffuseHeight*diffuseDepth*sources;
        const diffuseTarget=()=>new WebGLRenderTarget(diffuseWidth,diffuseRows,{
          depthBuffer:false,minFilter:LinearFilter,magFilter:LinearFilter,wrapS:RepeatWrapping,
          ...(halfFloat?{type:HalfFloatType}:{})
        });
        volumeDiffuseTarget??=diffuseTarget();volumeDiffuseScratch??=diffuseTarget();
        volumeDiffuseExtra??=diffuseTarget();
        for(const target of [volumeDiffuseTarget,volumeDiffuseScratch,volumeDiffuseExtra]){
          if(target&&(target.width!==diffuseWidth||target.height!==diffuseRows)){
            target.setSize(diffuseWidth,diffuseRows);volumeLightKey=undefined;
          }
        }
        const diffuseFinal=volumeDiffuseExtra;
        const currentSun=optics.uSceneSun.value.slice(0,optics.uSceneSunCount.value);
        const lightKey=JSON.stringify([lightWidth,lightHeight,depth,diffuseWidth,diffuseRows,optics.uLightSteps.value,currentSun.length]);
        const minDot=Math.cos(lightAngleTolerance*Math.PI/180);
        const moved=currentSun.some((v,i)=>!bakedVolumeSun[i]||v.dot(bakedVolumeSun[i])<minDot);
        if(lightKey!==volumeLightKey||moved||targets.version(volumeLightTarget)===undefined||targets.version(diffuseFinal)===undefined){
          // Store the exact frame used at bake time, even when a small
          // change of sun direction stays inside the cache tolerance.
          currentSun.forEach((sun,i)=>{
            const axis=Math.abs(sun.y)<.99?new Vector3(0,1,0):new Vector3(1,0,0);
            const x=axis.cross(sun).normalize(),z=new Vector3().crossVectors(x,sun);
            optics.uSolarFrame.value[i].set(x.x,sun.x,z.x,x.y,sun.y,z.y,x.z,sun.z,z.z);
          });
          drawAtlas(volumeLightMaterial,volumeLightTarget);
          optics.uSceneDirect.value=volumeLightTarget.texture;
          optics.uSceneDiffuseHigherOrder.value=false;
          optics.uSceneDiffuseBase.value=optics.uSceneDiffusePrevious.value=null;
          drawAtlas(volumeDiffuseMaterial,volumeDiffuseTarget);
          optics.uSceneDiffuseBase.value=optics.uSceneDiffusePrevious.value=volumeDiffuseTarget.texture;
          optics.uSceneDiffuseHigherOrder.value=true;
          drawAtlas(volumeDiffuseMaterial,volumeDiffuseScratch);
          optics.uSceneDiffusePrevious.value=volumeDiffuseScratch.texture;
          drawAtlas(volumeDiffuseMaterial,volumeDiffuseExtra);
          optics.uSceneDiffuseHigherOrder.value=false;
          optics.uSceneDiffusePrevious.value=optics.uSceneDiffuseBase.value=null;
          volumeLightKey=lightKey;bakedVolumeSun=currentSun.map(v=>v.clone());
          atlasKey=undefined;
        }
        optics.uSceneDirect.value=volumeLightTarget.texture;
        optics.uSceneDiffuse.value=diffuseFinal.texture;
      }
      const key = transportInputKey(atlasMaterial.uniforms, atlasMaterial.defines);
      if (key === undefined || key !== atlasKey || targets.version(atlas) === undefined) {
        drawAtlas(atlasMaterial, atlas);
        atlasKey = key;
      }
    },
    dispose() {
      weather?.dispose();
      releaseGraphics();
      group.removeFromParent();
    },
  };
}

export function createSystemLayer(
  renderer: WebGLRenderer, radianceScale: { value: number }, policy: RadiancePolicy, drawPanorama: (position: Vec3) => void,
  invalidate: () => void, startupAssets: ReturnType<typeof createStartupAssets>, lensedStars: ReturnType<typeof createLensedStarCatalog>,
  opticalTableResolution: OpticalTableResolution = 'full',
  requestFrame: () => void = invalidate,
  resourceTasks = createGpuTaskScheduler(renderer.getContext() as WebGL2RenderingContext),
) {
  const scene = new Scene();
  const graph = createSystemGraph();
  const geometryUploader = createGeometryUploader(renderer);
  const terrainPages=createTerrainPageCache(renderer,requestFrame,invalidate,geometryUploader.upload);
  let virtualTerrain=false,displacedTerrain=false;
  const localMeshes = createLocalMeshLayer(scene,radianceScale,policy.planetGain,8*1024*1024,invalidate,undefined,geometryUploader.upload);
  const targets = targetRegistryFor(renderer);
  const transportBodies: ReturnType<typeof createPlanetMesh>[] = [];
  const atlasGeometry = new BufferGeometry();
  atlasGeometry.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  const atlasQuad = new Mesh<BufferGeometry, ShaderMaterial | ShaderMaterial[]>(atlasGeometry, []);
  atlasQuad.frustumCulled = false;
  const atlasScene = new Scene();
  atlasScene.add(atlasQuad);
  const atlasCamera = new OrthographicCamera();
  function drawAtlas(material: ShaderMaterial, target: WebGLRenderTarget) {
    const previous = renderer.getRenderTarget();
    const face = renderer.getActiveCubeFace(), level = renderer.getActiveMipmapLevel();
    atlasQuad.material = material;
    try {
      renderer.setRenderTarget(target);
      targets.write(target,'system.atmosphere-transport',target.textures.length * (target.textures[0].type === HalfFloatType ? 8 : 4),
        () => renderer.render(atlasScene, atlasCamera));
    } finally {
      renderer.setRenderTarget(previous, face, level);
    }
  }
  const minors = createMinorLayer(scene, radianceScale, policy.planetGain);
  let mapOpacity = 0;
  const orbitBatch = createOrbitBatch();
  const gasDeckBatch = createGasDeckBatch();
  scene.add(gasDeckBatch.mesh);
  const projection = new FrameProjection();
  const { viewport: deckViewport, frustum: viewFrustum, cameraToWorld } = projection;
  const deckInstances: GasDeckInstance[] = [];
  const deckBodies: ReturnType<typeof createPlanetMesh>[] = [];
  const skyScene = new Scene();
  const skyCamera = new PerspectiveCamera(48, 1, 1, 150);
  const stellarSurfaceMap = createStellarSurfaceMap(renderer);
  const stars = Array.from({ length: 2 }, () => createEmissiveStar(scene, skyScene, radianceScale, stellarSurfaceMap, policy.stellarGain));
  const solarBaker = createSolarTransmissionBaker(renderer);
  const scatteringBaker = createBrunetonBaker(renderer, opticalTableResolution);
  const cloudNoise = createCloudNoiseTable(renderer);
  const auroraIntegral = createAuroraIntegralTable();
  const horizonBaker = createTerrainHorizonBaker(renderer);
  const columnTables = createAtmosphereColumnTables(startupAssets.loadColumn);
  const atmosphereUpdates = createAtmosphereUpdates(invalidate,renderer.capabilities.maxTextureSize);
  const blackHoleSkyScene = new Scene();
  let blackHoleSky: ReturnType<typeof createBlackHoleSky> | undefined;
  let blackHole: ReturnType<typeof createBlackHoleRenderer> | undefined;
  const warmScene = new Scene();
  const warmMaterials: ShaderMaterial[] = [];
  const geometry = new SphereGeometry(1, 80, 56);
  const smallGeometry = new SphereGeometry(1, 24, 16);
  const tinyGeometry = new SphereGeometry(1, 12, 8);
  const proxyGeometry = new PlaneGeometry(2, 2);
  const mediumGeometry = new SphereGeometry(1, 40, 28);
  const largeGeometry = new SphereGeometry(1, 56, 40);
  const orthographicCamera = new OrthographicCamera();
  const perspectiveCamera = new PerspectiveCamera();
  const target = new Vector3();
  const projected = new Vector3();
  const bodyBounds = new Sphere();
  let activeCamera: OrthographicCamera | PerspectiveCamera;
  const bodies = new Map<string, ReturnType<typeof createPlanetMesh>>();
  const textures = new Map<string, {
    appearance: ScenePlanet['appearance'];
    globe: GlobeTextures;
    width: number;
  }>();
  const desiredWidths = new Map<string, number>();
  const textureViews = new Map<string,Vec3>();
  const failedWidths = new Map<string, number>();
  let texturePlan: TexturePlan | undefined;
  let textureWorkSuspended = false;
  let focusedBody: string | undefined;
  const bodyTextures = new Map<string, string>();
  let worker: Worker | undefined;
  let workerUnavailable = false;
  let constrained = false;
  let upgrading: TextureUpgrade | undefined;
  let completedUpgrade: PlanetTextureResult | undefined;
  let textureMaximum: number = baseTextureWidth;
  let stellarMapNeeded = false;
  const horizonCandidates: ReturnType<typeof createPlanetMesh>[] = [];
  let lights: readonly SceneLight[] = [];
  let eclipseVersion = 0;
  let lightHours = NaN;
  let frameLights: SceneLight[] = [];
  let blackHoleModel: SpaceScene['blackHole'];
  let hasMinorGeometry = false;
  const partitionCenter = new Vector3();
  const localCasters: SphereCaster[] = [];
  let width = 1, height = 1;
  let preparedView: SpaceCamera | undefined;
  let sceneRevision = 0;
  let volumePreparation:AbortController|undefined;
  let volumes:ReturnType<typeof createVolumeResidency>|undefined;
  function refreshAtmosphere(planet: ScenePlanet, atlas?: OpticalVolumeAtlas) {
    const body = bodies.get(planet.id);
    const key = bodyTextures.get(planet.id);
    const entry = key === undefined ? undefined : textures.get(key);
    if (!body || !entry) return;
    // The worker input holds the initial orbit pose. Keep the latest pose
    // and any terrain upgrade installed while the worker was running.
    const { x, y, z } = body.group.position;
    const visible = body.group.visible;
    body.update({ ...planet, position: [x, y, z] }, entry.globe, orderedAtmosphereLayers(planet.appearance.atmosphere),
      virtualTerrain, atlas, volumes?.pending(planet.id));
    body.group.visible = visible;
    if (!atlas) body.releaseAtlas();
    eclipseVersion++;
    // A hardware or physical-domain fallback may need asynchronous column
    // data. Never publish it into a new system that happens to reuse the ID.
    const revision = sceneRevision;
    const ready = body.columnReady;
    void ready.then(() => {
      if (revision !== sceneRevision || body.columnReady !== ready) return;
      body.prepareOpticalResources();
      invalidate();
    }).catch(error => {
      if (revision === sceneRevision) console.warn('Atmosphere preparation failed for ' + planet.id, error);
    });
  }
  let resourceFrame = 0;
  const resourceLastUsed = new WeakMap<ReturnType<typeof createPlanetMesh>,number>();

  function residentTextures() {
    return [...textures].map(([key, entry]) => ({ key, terrain: entry.appearance.terrain, width: entry.width }));
  }

  function detailBudget() { return textureLodBudget(constrained); }

  function replaceTexture(key: string, globe: GlobeTextures, width: number) {
    const entry = textures.get(key)!;
    const previous = entry.globe;
    entry.globe = globe;
    entry.width = width;
    for (const [id, textureKey] of bodyTextures) {
      if (textureKey === key) bodies.get(id)?.setTexture(globe);
    }
    disposeGlobe(previous);
  }

  function restoreBaseTexture(key: string) {
    const prepared = startupAssets.surfaces.get(key);
    if (prepared) replaceTexture(key, globeTexture(prepared), baseTextureWidth);
  }

  function finishTextureUpgrade(message: PlanetTextureResult) {
    if (!upgrading || upgrading.key !== message.key || upgrading.width !== message.width) return;
    const job = upgrading;
    upgrading = undefined;
    const entry = textures.get(job.key);
    if (!entry || !texturePlan) return;
    if (message.kind === 'error' || !validTerrain(message.texture, entry.appearance, job.width)) {
      // Fall back to a smaller tier on this surface only; do not disable all
      // moons because one generator request failed. Retry after scene change.
      failedWidths.set(job.key, job.width / 2);
      invalidate();
      return;
    }
    const victims = texturePlan && textureEvictions(texturePlan, residentTextures(), job, detailBudget());
    if (victims) {
      const globe = globeTexture(message.texture);
      // Three.js normally uploads on first sampling. Make the upload an
      // explicit queued operation before publishing the complete texture.
      try {
        renderer.initTexture(globe.surface);
        if (globe.liquid) renderer.initTexture(globe.liquid);
      } catch (error) {
        disposeGlobe(globe);
        throw error;
      }
      for (const key of victims) restoreBaseTexture(key);
      replaceTexture(job.key, globe, job.width);
    }
    if (victims) invalidate();
    // A discarded result does not modify the visible scene.
    requestFrame();
  }

  function stopTextureUpgrade() {
    worker?.terminate();
    worker = undefined;
    upgrading = undefined;
    completedUpgrade = undefined;
  }

  function suspendTextureWork() {
    if (textureWorkSuspended) return;
    textureWorkSuspended = true;
    if (virtualTerrain) {
      for(const body of bodies.values()){body.setTerrainPatches([]);body.setTerrainPages(undefined);}
      terrainPages.clear();
    }
    if (localMeshes.hasMeshes) localMeshes.cancelAssetRequests();
    texturePlan = undefined;
    textureViews.clear();
    resourceTasks.cancel();
    horizonCandidates.length = 0;
    stellarMapNeeded = false;
    // Idle workers remain reusable. Active jobs for an abandoned scene
    // must stop competing with the destination's CPU resource preparation.
    if (upgrading && !completedUpgrade) stopTextureUpgrade();
    else if (completedUpgrade) {
      completedUpgrade = undefined;
      upgrading = undefined;
    }
  }

  function disableWorker(event?: Event) {
    if (event && event.currentTarget !== worker) return;
    stopTextureUpgrade();
    workerUnavailable = true;
  }

  function prioritizePlanetTexture(id?: string) {
    if (focusedBody === id) return;
    focusedBody = id;
    invalidate();
  }

  function startTextureUpgrade(job: TextureUpgrade) {
    try {
      if (!worker) {
        worker = new Worker(new URL('./planet-texture-worker.ts', import.meta.url), { type: 'module' });
        worker.addEventListener('message', (event: MessageEvent<PlanetTextureResult>) => {
          if (event.currentTarget !== worker || !upgrading
            || event.data.key !== upgrading.key || event.data.width !== upgrading.width) return;
          if (!texturePlan) {
            upgrading = undefined;
            return;
          }
          // Apply only after the next frame has calculated the CURRENT
          // camera demands, not asynchronously against the previous view.
          completedUpgrade = event.data;
          requestFrame();
        });
        worker.addEventListener('error', disableWorker);
        worker.addEventListener('messageerror', disableWorker);
      }
      const { appearance } = textures.get(job.key)!;
      const request: PlanetTextureRequest = { ...job, appearance,view:textureViews.get(job.key) };
      upgrading = job;
      worker.postMessage(request);
    } catch {
      disableWorker();
    }
  }

  function updateTexturePlan(demands: readonly TextureDemand[], maxWidth: number) {
    textureMaximum = maxWidth;
    textureViews.clear();
    for(const d of demands)if(d.view)textureViews.set(d.key,d.view);
    texturePlan = planTextureLod(demands, detailBudget());
    for (const [key, width] of texturePlan.desired) desiredWidths.set(key, width);
  }

  function collectTextureTasks(tasks: GpuResourceTask[], allowBackground: boolean, residents: ReturnType<typeof residentTextures>) {
    if (!texturePlan) return;
    const budget = detailBudget();
    const overLimit = residents.find(entry => entry.width > textureMaximum)?.key;
    const victim = overLimit ?? trimTextureBudget(texturePlan, residents, budget)?.[0];
    if (victim !== undefined) {
      tasks.push({ key: 'texture-trim', priority: 0, run: () => {
        restoreBaseTexture(victim);
        invalidate();
      } });
      return;
    }
    if (completedUpgrade) {
      tasks.push({ key: 'texture-upload', priority: 1, run: () => {
        const result = completedUpgrade;
        completedUpgrade = undefined;
        if (result) finishTextureUpgrade(result);
      } });
      return;
    }
    if (workerUnavailable) return;
    const next = nextTextureUpgrade(texturePlan, residents);
    if (upgrading) {
      const stale = upgrading.width > (texturePlan.targets.get(upgrading.key) ?? baseTextureWidth);
      const foregroundWaiting = next && next.key !== upgrading.key && upgrading.width > 512 && next.width <= 512
        && (textures.get(next.key)?.width ?? baseTextureWidth) < 512;
      if (stale || foregroundWaiting) stopTextureUpgrade();
    }
    // CPU work is not a GPU task, but do not launch a new expensive
    // generation while the visible frame queue is under pressure.
    if (!upgrading && next) {
      if (allowBackground) startTextureUpgrade(next);
      else requestFrame();
    }
  }

  function serviceBackground(allowBackground: boolean) {
    if (textureWorkSuspended) return;
    // Resource mutations happen only in dispatch, after demand collection.
    // Reuse one consistent residency snapshot across the planners.
    const residents = residentTextures();
    const tasks: GpuResourceTask[] = [];
    collectTextureTasks(tasks, allowBackground, residents);
    // Avoid running a second geology worker concurrently with a full cube.
    if(upgrading)terrainPages.pause();
    else terrainPages.collect(tasks,allowBackground);
    const localPrefetch=localMeshes.streamingTask();
    if(localPrefetch)tasks.push(localPrefetch);
    // Prefer a visible horizon over an optional stellar surface map.
    // At most one resource operation is dispatched after visible passes.
    const body = horizonCandidates.find(candidate => candidate.horizonPending);
    if (body) tasks.push({ key: 'horizon-face', priority: 2, run: () => {
      if (body.bakeHorizonFace()) invalidate();
    } });
    if (stellarMapNeeded && !stellarSurfaceMap.ready.value) {
      tasks.push({ key: 'stellar-face', priority: 3, run: () => {
        stellarSurfaceMap.bakeNextFace(constrained);
        if (stellarSurfaceMap.ready.value) invalidate();
      } });
    }
    // A shared optional-residency budget includes terrain detail and
    // all per-body transport/horizon caches. Visible resources are pinned;
    // a budget never reduces the requested optical resolution.
    const budget = (constrained ? 12 : 64) * 1024 * 1024;
    const entries: GpuCacheEntry[] = [];
    for (const [id,body] of bodies) {
      const active = body.group.visible;
      const lastUsed = resourceLastUsed.get(body) ?? 0;
      if (body.atlasBytes) entries.push({key:'atlas:'+id,bytes:body.atlasBytes,active,lastUsed,dispose:body.releaseAtlas});
      if (body.horizonBytes) entries.push({key:'horizon:'+id,bytes:body.horizonBytes,active,lastUsed,dispose:body.releaseHorizon});
    }
    const terrainBytes = residents.reduce((sum,r)=>sum+extraTextureBytes(r.terrain,r.width),0);
    const victim = selectIdleGpuEvictions(entries,Math.max(0,budget-terrainBytes-terrainPages.bytes))[0];
    if(victim)tasks.push({key:'idle-cache:'+victim.key,priority:0,run:victim.dispose});
    resourceTasks.reconcile(tasks);
    const ran = resourceTasks.dispatch(allowBackground);
    if (ran || resourceTasks.pending) requestFrame();
  }

  function disposeBlackHole() {
    blackHole?.dispose();
    blackHoleSky?.dispose();
    blackHole = blackHoleSky = undefined;
  }

  function getBlackHoleSky() {
    if (!blackHoleSky) {
      blackHoleSky = createBlackHoleSky(renderer, blackHoleSkyScene, radianceScale, drawPanorama, lensedStars, policy.skyGain, policy.pointGain);
      blackHole = createBlackHoleRenderer(renderer, scene, blackHoleSky, radianceScale, policy.diskGain);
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
    projection.prepare(camera);
    skyCamera.quaternion.copy(camera.quaternion);
    skyCamera.fov = view.projection === 'perspective' ? view.verticalFov : 48;
    skyCamera.setViewOffset(width, height, (.5 - centerX) * width, (.5 - centerY) * height, width, height);
    skyCamera.updateMatrixWorld();
    preparedView = view;
    return camera;
  }

  return {
    prioritizePlanetTexture,
    suspendTextureWork,
    serviceBackground,
    get textureLodDiagnostics() {
      const residents = residentTextures();
      return { budgetBytes: detailBudget(), residentBytes: residents.reduce((sum, r) => sum + extraTextureBytes(r.terrain, r.width), 0),
        pending: upgrading && { ...upgrading }, unavailable: workerUnavailable,
        bodies: [...bodyTextures].map(([id, key]) => ({ id, key, width: textures.get(key)?.width,
          desired: texturePlan?.desired.get(key), target: texturePlan?.targets.get(key) })) };
    },
    releaseGraphics() {
      terrainPages.dispose();
      localMeshes.dispose();
      geometryUploader.dispose();
      graph.reset();
      transportBodies.length = 0;
      sceneRevision++;
      volumePreparation?.abort();volumePreparation=undefined;volumes=undefined;
      suspendTextureWork();
      resourceTasks.reset();
      stopTextureUpgrade();
      for (const body of bodies.values()) body.releaseGraphics(true);
      for (const material of warmMaterials) material.dispose();
      warmMaterials.length = 0;
      warmScene.clear();
      for (const { globe } of textures.values()) disposeGlobe(globe);
      orbitBatch.releaseGraphics();
      minors.release();
      gasDeckBatch.releaseGraphics();
      geometry.dispose();
      atlasGeometry.dispose();
      atlasQuad.material = [];
      smallGeometry.dispose();
      tinyGeometry.dispose();
      proxyGeometry.dispose();
      mediumGeometry.dispose();
      largeGeometry.dispose();
      for (const star of stars) star.releaseGraphics();
      stellarSurfaceMap.releaseGraphics();
      solarBaker.dispose();
      scatteringBaker.dispose();
      cloudNoise.releaseGraphics();
      auroraIntegral.releaseGraphics();
      horizonBaker.dispose();
      disposeBlackHole();
    },
    reduceResourceUse() {
      if (constrained) return;
      constrained = true;
      stellarSurfaceMap.releaseGraphics();
      suspendTextureWork();
      stopTextureUpgrade();
      startupAssets.detailedSurfaces.clear();
      solarBaker.trimIdle(0);
      scatteringBaker.trimIdle(0);
      for (const [key, entry] of textures) if (entry.width > baseTextureWidth) restoreBaseTexture(key);
      desiredWidths.clear();
    },
    async prepareInitialHorizon(id: string, run: (work: () => void) => Promise<void>) {
      if (!constrained && lights.length) await bodies.get(id)?.prepareHorizon(run);
    },
    async setScene(world: SpaceScene, initialPlanetId?: string,
      runOpticalWork: (work: () => void) => Promise<void> = async work => {
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        work();
      }) {
      const revision = ++sceneRevision;
      volumePreparation?.abort();
      const volumeController=new AbortController();volumePreparation=volumeController;
      localMeshes.cancelAssetRequests();
      suspendTextureWork();
      // Batch only a few unique cold base maps at a time. This overlaps
      // cache reads without queuing an entire superseded system in the worker.
      const cold = [...new Map(world.planets.map(({ appearance }) =>
        [surfaceAssetKey(appearance), appearance] as const)).values()]
        .filter(appearance => !startupAssets.surfaces.has(surfaceAssetKey(appearance)));
      for (let offset = 0; offset < cold.length; offset += 4) {
        await Promise.all(cold.slice(offset, offset + 4).map(appearance => startupAssets.loadBase(appearance)));
        if (revision !== sceneRevision) return;
      }
      const residency=createVolumeResidency(world.planets,volumeController.signal);
      const initialVolume=initialPlanetId ? await residency.load(initialPlanetId) : undefined;
      if(revision!==sceneRevision)return;
      volumes=residency;
      suspendTextureWork();
      desiredWidths.clear();
      failedWidths.clear();
      focusedBody = undefined;
      virtualTerrain=world.terrainStreaming===true;
      displacedTerrain=virtualTerrain&&world.terrainDisplacement===true;
      lights = world.lights ?? [];
      frameLights = lights.map(light => light.positionAt ? { ...light } : light);
      lightHours = NaN;
      blackHoleModel = world.blackHole;
      // Retain the precompiled black-hole renderer between destinations.
      minors.set(world.minors);
      hasMinorGeometry = Boolean(world.minors?.targets.length || world.minors?.groups.length);
      localMeshes.set(world.meshes);
      orbitBatch.setOrbits(world.orbits ?? []);
      bodyTextures.clear();
      const inUse = new Set<string>();
      for (const planet of world.planets) {
        const { appearance } = planet;
        const layers = orderedAtmosphereLayers(appearance.atmosphere);
        const key = surfaceAssetKey(appearance);
        bodyTextures.set(planet.id, key);
        inUse.add(key);
        let entry = textures.get(key);
        if (!entry) {
          const prepared = startupAssets.surfaces.get(key);
          if (!prepared) throw new Error('Initial surface asset is missing');
          const detail = !constrained && planet.id === initialPlanetId
            ? startupAssets.detailedSurfaces.get(key) : undefined;
          const globe = globeTexture(detail ?? prepared);
          if (detail) startupAssets.detailedSurfaces.delete(key);
          const width = detail ? detail.faces ? Math.round(detail.size * 16 / 5) : detail.width : baseTextureWidth;
          entry = { appearance, globe, width };
          textures.set(key, entry);
        }
        let body = bodies.get(planet.id);
        if (!body) {
          body = createPlanetMesh(geometry, radianceScale, policy.planetGain, solarBaker, renderer, atmosphereUpdates, cloudNoise, horizonBaker, columnTables, auroraIntegral, scatteringBaker, invalidate, drawAtlas);
          bodies.set(planet.id, body);
          scene.add(body.group);
        }
        body.update(planet, entry.globe, layers, virtualTerrain,
          planet.id === initialPlanetId ? initialVolume : undefined, residency.pending(planet.id));
      }
      for (const [id, body] of bodies) {
        if (bodyTextures.has(id)) continue;
        body.dispose();
        bodies.delete(id);
      }
      for (const [key, { globe }] of textures) {
        if (inUse.has(key)) continue;
        disposeGlobe(globe);
        textures.delete(key);
      }
      startupAssets.trimSurfaces(inUse);
      const activeBodies = [...bodies.values()];
      // Column requests have already started in body.update. Preserve
      // their concurrency, but serialize the GPU side of preparation.
      await Promise.all(activeBodies.map(body => body.columnReady));
      for (const body of activeBodies) {
        if (revision !== sceneRevision) return;
        await runOpticalWork(() => {
          if (revision === sceneRevision) body.prepareOpticalResources();
        });
      }
    },
    resize(nextWidth: number, nextHeight: number) {
      width = nextWidth;
      height = nextHeight;
      preparedView = undefined;
    },
    setMeshPose: localMeshes.setPose,
    sweepTerrainBodyFixed(id:string,from:Vec3,to:Vec3){
      return bodies.get(id)?.sweepTerrainBodyFixed(from,to)??{status:'unavailable' as const};
    },
    queryTerrainContact(id:string,position:Vec3,offsetMeters:Vec3=[0,0,0]){
      return bodies.get(id)?.terrainContact(position,offsetMeters);
    },
    setPlanetPosition(id: string, position: Vec3) {
      const p = bodies.get(id)?.group.position;
      if (!p || (p.x === position[0] && p.y === position[1] && p.z === position[2])) return false;
      eclipseVersion++;
      p.set(...position);
      return true;
    },
    showOrbits(selectedId: string | undefined, opacity: number) {
      mapOpacity = opacity;
      orbitBatch.show(selectedId, opacity);
    },
    project(position: Vec3) {
      projection.toView(activeCamera, projected.set(...position), projected);
      if (-projected.z < activeCamera.near || -projected.z > activeCamera.far) return;
      projected.applyMatrix4(activeCamera.projectionMatrix);
      return { x: (projected.x + 1) / 2, y: (1 - projected.y) / 2 };
    },
    prepareCamera,
    catalogueShaderJobs(appearances: readonly PlanetAppearance[]): ShaderJob[] {
      // Keep one real material for every program variant alive for this
      // renderer's lifetime. Disposing the final material would evict its
      // program from Three.js's reference-counted program cache.
      if (!warmMaterials.length) {
        const variants = new Set<string>();
        function add(fragmentShader: string, defines: Record<string, number>, atmosphere = false, proxy = false) {
          const bake = fragmentShader === atmosphereAtlasBakeShader;
          const material = new ShaderMaterial({ defines: proxy ? { ...defines, PLANET_PROXY: 1 } : defines,
            vertexShader: bake ? atmosphereBakeVertex : proxy ? planetProxyVertexShader : vertexShader, fragmentShader,
            ...(bake ? { glslVersion: GLSL3, depthTest: false, depthWrite: false } : {}),
            ...(atmosphere ? { transparent: true, depthWrite: false, blending: CustomBlending,
              blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor, blendSrcAlpha: ZeroFactor,
              blendDstAlpha: OneMinusSrcAlphaFactor } : {}) });
          material.name = bake ? '대기 산란' : atmosphere ? '대기' : fragmentShader === gasDeckShader ? '가스 행성' : '행성 표면';
          warmMaterials.push(material);
          const mesh = new Mesh(geometry, material);
          mesh.frustumCulled = false;
          warmScene.add(mesh);
        }
        function addUnique(family: string, shader: string, defines: Record<string, number>, atmosphere = false, proxy = false) {
          const key = JSON.stringify([family, proxy, defines]);
          if (variants.has(key)) return;
          variants.add(key);
          add(shader, defines, atmosphere, proxy);
        }
        for (const appearance of appearances) {
          const layers = orderedAtmosphereLayers(appearance.atmosphere);
          const [radius] = JSON.parse(appearanceColumnKey(appearance)) as [number];
          const giant = appearance.terrain === 'gas';
          const defines = planetPassDefines(layers, giant, radius > 1, Boolean(appearance.atmosphere?.weather?.diffuseEmission));
          if (!giant) {
            addUnique('surface', surfaceAtlasShader, defines.surface);
            addUnique('surface', surfaceAtlasShader, defines.surface, false, true);
          }
          if (radius > 1) {
            addUnique('bake', atmosphereAtlasBakeShader, defines.bake);
            addUnique('composite', atmosphereCompositeShader, defines.composite, true);
            addUnique('composite', atmosphereCompositeShader, defines.composite, true, true);
          }
        }
        add(gasDeckShader, {});
        add(gasDeckShader, {}, false, true);
        for (const [name, shaders] of [['소천체 그림자', shadowProjection], ['소천체 표면', minorSurfaceShaders]] as const) {
          const material = new ShaderMaterial(shaders);
          material.name = name;
          warmMaterials.push(material);
          warmScene.add(new Mesh(geometry, material));
        }
      }
      const jobs: ShaderJob[] = warmScene.children.map((mesh, i) => ({
        name: warmMaterials[i].name,
        compile: () => renderer.compileAsync(mesh, perspectiveCamera, warmScene),
      }));
      return [
        ...jobs,
        { name: '소천체 궤도', compile: () => minors.prepareGuide(renderer, perspectiveCamera) },
        { name: '항성', compile: () => renderer.compileAsync(stars[0].mesh, perspectiveCamera, scene) },
        { name: '블랙홀', compile: () => {
          getBlackHoleSky();
          return blackHole!.prepareShaders(perspectiveCamera);
        } },
        { name: '블랙홀 배경', compile: () => getBlackHoleSky().prepareShaders(skyCamera) },
        { name: '항성광 투과', compile: () => solarBaker.prepareShaders() },
        { name: '다중 산란', compile: () => scatteringBaker.prepareShaders() },
        { name: '지형 지평선', compile: () => horizonBaker.prepareShaders() },
      ];
    },
    async prepareSharedResources(blackHolePosition: Vec3 | undefined,
      run: (work: () => void) => Promise<void>) {
      const integralData = loadAuroraIntegralData();
      await run(() => cloudNoise.bake());
      const pixels = await integralData;
      await run(() => {
        auroraIntegral.prepare(pixels);
        if (auroraIntegral.map.value) renderer.initTexture(auroraIntegral.map.value);
      });
      await run(() => blackHole?.prepare());
      if (blackHolePosition) await run(() => blackHoleSky?.update(skyCamera, blackHolePosition, constrained));
      // Preserve all six faces and mipmaps, but yield between each face.
      let more = true;
      while (more) await run(() => { more = stellarSurfaceMap.bakeNextFace(constrained); });
    },
    draw(
      view: SpaceCamera, elapsedHours: number, system: Vec3, begin: () => void,
      quality = 1, cloudDetail = true, allowPlanetProxy = false, atmosphereQuality = quality, allowBackground = true, deferBackground = false,
    ) {
      textureWorkSuspended = false;
      resourceFrame++;
      const camera = prepareCamera(view);
      let drawSkyStars = false, coversBackground: boolean | undefined;
      let celestialNear = -Infinity, stellarNear = -Infinity;
      let localAtmosphere: LocalAtmosphere | undefined;
      const demands = new Map<string, TextureDemand>();
      const volumeDemand = new Map<string, number>();
      const maxWidth = maximumTextureLod(renderer.capabilities.maxTextureSize, renderer.capabilities.maxCubemapSize, constrained);
      transportBodies.length = 0;
      graph.execute({
        prepare() {
          renderer.getDrawingBufferSize(deckViewport);
          projection.resize(camera, deckViewport.x, deckViewport.y);
          if (lightHours !== elapsedHours) {
            for (let i = 0; i < lights.length; i++) {
              const light = lights[i];
              if (light.positionAt) frameLights[i].position = light.positionAt(elapsedHours);
            }
            eclipseVersion++;
            lightHours = elapsedHours;
          }
          const { perspective } = projection;
          let needsSurfaceMap = false;
          for (const [index, star] of stars.entries()) {
            const light = blackHoleModel ? undefined : frameLights[index];
            const bounds = star.update(light, camera, skyCamera, elapsedHours);
            if (!bounds) continue;
            // The procedural detail fades out below this approximate screen radius.
            if ((light?.photosphere?.surfaceContrast ?? 0) > 0 && bounds.z * deckViewport.x >= 40) {
              needsSurfaceMap = true;
            }
            drawSkyStars ||= star.mesh.parent === skyScene;
          }
          stellarMapNeeded = needsSurfaceMap && !stellarSurfaceMap.ready.value;
          horizonCandidates.length = 0;
          if (blackHoleModel) getBlackHoleSky().update(camera, system, constrained);
          coversBackground = blackHole?.update(blackHoleModel, camera, elapsedHours, quality);
          deckInstances.length = deckBodies.length = 0;
          if (bodies.size) {
            for (const [id, body] of bodies) {
              const { position, scale } = body.group;
              const radius = scale.x * body.atmosphereRadius;
              const geometryRadius=displacedTerrain&&body.patchEligible?scale.x*(1+terrainRelief.heightScale):scale.x;
              // A pending hydrostatic column can extend to two reference radii.
              const extent = volumes?.pending(id) ? 2*scale.x : radius;
              const visible = viewFrustum.intersectsSphere(bodyBounds.set(position, Math.max(extent,geometryRadius,scale.x * body.ringRadius)));
              body.group.visible = visible;
              body.setDeckBatched(false);
              if (visible) {
                let priorityDemand:TextureDemand|undefined;
                resourceLastUsed.set(body,resourceFrame);
                const depth = -projection.toView(camera, position, body.centerInView).z;
                const screenRadius = projection.radiusPixels(radius, depth);
                if (projection.radiusPixels(scale.x, depth) >= .5) volumeDemand.set(id, screenRadius);
                // Evaluate every visible solid surface independently of mesh LOD,
                // atmosphere size and the presence of a larger parent planet.
                const key = bodyTextures.get(id);
                const entry = key === undefined ? undefined : textures.get(key);
                if (key !== undefined && entry && viewFrustum.intersectsSphere(bodyBounds.set(position, scale.x))) {
                  // The off-axis tangent silhouette grows near the camera.
                  // Use its actual projected half-extent, not r / centre depth.
                  const distance = body.centerInView.length();
                  const solidPixels = surfaceFootprint(scale.x, body.centerInView.x, body.centerInView.y, depth,
                    Math.abs(camera.projectionMatrix.elements[0]) * deckViewport.x * .5, projection.focalPixels,
                    Math.hypot(deckViewport.x, deckViewport.y), perspective);
                  const demand = demands.get(key);
                  const focused = id === focusedBody;
                  if (!demand) {
                    priorityDemand={ key, terrain: entry.appearance.terrain, radius: solidPixels,
                      distance: Math.max(0, distance - scale.x), focused, previous: desiredWidths.get(key) ?? baseTextureWidth,
                      maximum: Math.min(maxWidth, failedWidths.get(key) ?? maxWidth), resident: entry.width };
                    demands.set(key,priorityDemand);
                  } else {
                    if(solidPixels>demand.radius)priorityDemand=demand;
                    demand.radius = Math.max(demand.radius, solidPixels);
                    demand.distance = Math.min(demand.distance, Math.max(0, distance - scale.x));
                    demand.focused ||= focused;
                  }
                }
                // Shared mesh tiers for every planet and atmosphere. The new
                // tiers keep nominal sphere silhouette sagitta below .35px
                // at their upper radius; the original close-up mesh remains.
                const proxy = allowPlanetProxy && canUsePlanetProxy(screenRadius, radius, depth, camera.near, camera.far);
                body.setGeometry(proxy ? proxyGeometry : screenRadius < 4 ? tinyGeometry
                  : screenRadius < 24 ? smallGeometry
                  : screenRadius < 64 ? mediumGeometry
                  : screenRadius < 128 ? largeGeometry : geometry, proxy);
                body.prepareView(camera, frameLights, perspective, elapsedHours, atmosphereQuality,
                  screenRadius, cloudDetail, constrained, cameraToWorld, deckViewport,
                  eclipseVersion, bodies.values());
                if(priorityDemand&&priorityDemand.terrain!=='gas'){
                  priorityDemand.view=body.textureViewDirection(perspective);
                  if (virtualTerrain) {
                    priorityDemand.localBodyId=id;
                    const altitude=body.centerInView.length()-scale.x;
                    priorityDemand.localDetail=perspective&&altitude>0&&altitude<scale.x*.15;
                    priorityDemand.localUvPerPixel=Math.max(0,altitude)/(2*scale.x*Math.max(1,projection.focalPixels));
                  }
                }
                transportBodies.push(body);
                if (body.horizonPending) {
                  if (id === focusedBody) horizonCandidates.unshift(body);
                  else horizonCandidates.push(body);
                }
                const deck = body.gasDeckInstance;
                if (deck) { deckInstances.push(deck); deckBodies.push(body); }
              }
            }
          }
          if(virtualTerrain){
            let best:TextureDemand|undefined;
            if(!constrained&&!blackHoleModel)for(const d of demands.values()){
              if(d.localDetail&&d.view&&d.radius>=128&&(!best||d.radius>best.radius))best=d;
            }
            const selected=best?.localBodyId?bodies.get(best.localBodyId):undefined;
            const patchRadius=displacedTerrain&&selected?.patchEligible?selected.group.scale.x*metersPerSystemUnit:0;
            terrainPages.prepare(best?.key,best?textures.get(best.key)?.appearance:undefined,best?.view,best?.localUvPerPixel,patchRadius);
            const pages=terrainPages.textures,patches=terrainPages.patches;
            for(const [id,body] of bodies){
              body.setTerrainPages(best&&bodyTextures.get(id)===best.key?pages:undefined);
              body.setTerrainPatches(body===selected&&patchRadius>0?patches:[]);
            }
          }
          if (gasDeckBatch.update(deckInstances, camera, deckViewport, perspective)) {
            for (const body of deckBodies) body.setDeckBatched(true);
          }
          localCasters.length = 0;
          if (localMeshes.hasMeshes) for (const body of bodies.values()) {
            const {position,scale} = body.group;
            // Match the opaque reference-sphere eclipse convention used by planets.
            localCasters.push({position:[position.x,position.y,position.z],radius:scale.x});
          }
          // A bounded activation batch can leave more nearby meshes to
          // instantiate. Invalidate the capture so the next frame progresses.
          if(localMeshes.prepare(camera,frameLights,localCasters))invalidate();
          if (localMeshes.hasMeshes && !blackHoleModel && !hasMinorGeometry) {
            celestialNear = Infinity;
            stellarNear = Infinity;
            let mediumCount=0,hasVisibleRing=false;
            for (const body of transportBodies) {
              if(body.ringRadius>0)hasVisibleRing=true;
              if(body.atmosphereRadius>1){mediumCount++;localAtmosphere=body.localAtmosphere;}
            }
            // A single medium with no other transparent celestial effects
            // can be composed in the object's own material. Complex overlap
            // requires a future ordered depth/transport pass.
            if(mediumCount!==1||hasVisibleRing)localAtmosphere=undefined;
            for(const star of stars){
              if(star.mesh.visible&&star.mesh.parent===scene){
                const depth=-projection.toView(camera,star.mesh.position,partitionCenter).z;
                stellarNear=Math.min(stellarNear,depth-Math.SQRT2*star.mesh.scale.x);
              }
            }
            // Include invisible and off-screen casters conservatively. Rings
            // use their entire bounding box, including vertical thickness.
            for (const body of bodies.values()) {
              const {position,scale} = body.group;
              const radius=scale.x*Math.max(body.atmosphereRadius,body.geometryRadius,body.ringRadius?Math.hypot(body.ringRadius,body.ringRadius,.5):0);
              const depth=-projection.toView(camera,position,partitionCenter).z;
              if(depth+radius>0)celestialNear=Math.min(celestialNear,depth-radius);
            }
            for (const light of frameLights) {
              const depth=-projection.toView(camera,partitionCenter.set(...light.position),partitionCenter).z;
              if(depth+light.radius>0)celestialNear=Math.min(celestialNear,depth-light.radius);
            }
          }
          minors.update(camera, elapsedHours, frameLights, projection, renderer);
        },
        transport() {
          // Prepare all body state before issuing any transport draw.
          // Preserve one complete atlas per visible body.
          for (const body of transportBodies) body.bakeTransport();
        },
        background() {
          begin();
          if (blackHoleModel && !coversBackground) renderer.render(blackHoleSkyScene, skyCamera);
          else if (drawSkyStars) renderer.render(skyScene, skyCamera);
        },
        geometry() { localMeshes.renderGeometry(renderer,camera,celestialNear,localAtmosphere,stellarNear); },
        resourcePlan() {
          volumes?.service(volumeDemand, focusedBody, refreshAtmosphere);
          updateTexturePlan([...demands.values()], maxWidth);
          // Standalone visual consumers retain their existing explicit service.
          if (!deferBackground) serviceBackground(allowBackground);
        },
      });
    },
    drawAnnotations(view: SpaceCamera, hours: number, timeMs: number) {
      if (!orbitBatch.visible) return false;
      // These paths are navigation guides; deliberately overlay the image.
      const camera = prepareCamera(view);
      const pending = minors.draw(renderer, camera, hours, mapOpacity, projection, timeMs, constrained, frameLights);
      orbitBatch.draw(renderer, camera, hours);
      return pending;
    },
    dispose() {
      terrainPages.dispose();
      localMeshes.dispose();
      geometryUploader.dispose();
      graph.reset();
      transportBodies.length = 0;
      sceneRevision++;
      volumePreparation?.abort();volumePreparation=undefined;volumes=undefined;
      suspendTextureWork();
      resourceTasks.reset();
      stopTextureUpgrade();
      desiredWidths.clear();
      failedWidths.clear();
      for (const body of bodies.values()) body.dispose();
      for (const { globe } of textures.values()) disposeGlobe(globe);
      geometry.dispose();
      atlasGeometry.dispose();
      atlasQuad.material = [];
      smallGeometry.dispose();
      tinyGeometry.dispose();
      proxyGeometry.dispose();
      mediumGeometry.dispose();
      largeGeometry.dispose();
      orbitBatch.dispose();
      minors.clear();
      gasDeckBatch.dispose();
      for (const star of stars) star.dispose();
      stellarSurfaceMap.releaseGraphics();
      solarBaker.dispose();
      scatteringBaker.dispose();
      cloudNoise.releaseGraphics();
      auroraIntegral.releaseGraphics();
      horizonBaker.dispose();
      columnTables.dispose();
      for (const material of warmMaterials) material.dispose();
      warmScene.clear();
      atmosphereUpdates.dispose();
      disposeBlackHole();
    },
  };
}
