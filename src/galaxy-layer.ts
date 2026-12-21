import {
  BufferAttribute, BufferGeometry, CustomBlending, DynamicDrawUsage, Data3DTexture, DataTexture, DataUtils, Float32BufferAttribute, HalfFloatType, LinearFilter, LinearMipmapLinearFilter,
  Matrix3, Matrix4, Mesh, NearestFilter, OrthographicCamera,
  OneFactor, PerspectiveCamera, Points, RedFormat, RepeatWrapping, RGBAFormat, Scene, ShaderMaterial, SrcAlphaFactor,
  Vector2, Vector3, WebGLRenderer, WebGLRenderTarget, ZeroFactor, type Texture,
} from 'three';
import type { GalaxyFrame } from './galaxy-camera';
import { armMapRadius, armMapSize, spiralDensityMap } from './galaxy-arms';
import { galacticMedium } from './galaxy-medium';
import { galaxySupport } from './galaxy-support';
import { createStarVisibility } from './galaxy-star-visibility';
import { broadNoiseLattice, broadNoiseMin, broadNoiseSize } from './galaxy-noise-lut';
import { radialDensityLut, radialLutSize, radialLutRadius, barLaneLut, barLutWidth, barLutHeight, barLutExtent, bulgeDensityLut, bulgeLutSize, bulgeLutExtent } from './galaxy-density-lut';
import { catalogStars, formationDensity, formationGrid, solarReference } from './galactic-structure';
import { backgroundStars, dust } from './galaxy-visuals';
import type { Vec3 } from './space-scene';
import { createLensedStarCatalog, encodeStarRadiance, samplePackedRadiance } from './lensed-star-catalog';

const pi = '3.141592653589793';

export function createGalaxyLayer(renderer: WebGLRenderer, radianceScale: { value: number }, skyGain: { value: number }, pointGain: { value: number }) {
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
  const panorama = { value: false };
  const angularSky = { value: false };
  const grid = formationGrid;
  const halfFloat = renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float');
  // Preserve low-density tails before ray integration. On WebGL2 devices
  // without float render targets retain the supported byte-texture path.
  const densityPixels = (data: Uint8Array | Float32Array) => data instanceof Float32Array
    ? Uint16Array.from(data, value => DataUtils.toHalfFloat(value)) : data;
  const formationTexture = new Data3DTexture(densityPixels(formationDensity(halfFloat)), grid.width, grid.height, grid.depth);
  if (halfFloat) formationTexture.type = HalfFloatType;
  formationTexture.format = RedFormat;
  formationTexture.minFilter = LinearFilter;
  formationTexture.magFilter = LinearFilter;
  formationTexture.needsUpdate = true;
  const armTexture = new DataTexture(densityPixels(spiralDensityMap(halfFloat)), armMapSize, armMapSize, RGBAFormat,
    halfFloat ? HalfFloatType : undefined);
  armTexture.generateMipmaps = true;
  armTexture.minFilter = LinearMipmapLinearFilter;
  armTexture.magFilter = LinearFilter;
  armTexture.needsUpdate = true;
  // Half-float sampled textures are core WebGL2; they do not require
  // floating-point render-target extensions. No mip filtering on these
  // analytic factors, because the ray filter is applied separately.
  const radialTexture = new DataTexture(Uint16Array.from(radialDensityLut(), DataUtils.toHalfFloat),
    radialLutSize, 1, RGBAFormat, HalfFloatType);
  const laneTexture = new DataTexture(Uint16Array.from(barLaneLut(), DataUtils.toHalfFloat),
    barLutWidth, barLutHeight, RedFormat, HalfFloatType);
  for (const texture of [radialTexture, laneTexture]) {
    texture.minFilter = texture.magFilter = LinearFilter;
    texture.needsUpdate = true;
  }
  const broadNoiseTexture = new Data3DTexture(Uint16Array.from(broadNoiseLattice(), value => DataUtils.toHalfFloat(value)), ...broadNoiseSize);
  broadNoiseTexture.type = HalfFloatType;
  broadNoiseTexture.format = RedFormat;
  broadNoiseTexture.minFilter = broadNoiseTexture.magFilter = LinearFilter;
  broadNoiseTexture.needsUpdate = true;
  const bulgeTexture = new Data3DTexture(Uint16Array.from(bulgeDensityLut(), value => DataUtils.toHalfFloat(value)), ...bulgeLutSize);
  bulgeTexture.type = HalfFloatType;
  bulgeTexture.format = RedFormat;
  bulgeTexture.minFilter = bulgeTexture.magFilter = LinearFilter;
  bulgeTexture.needsUpdate = true;
  const medium = {
    bulgeDensityField: { value: bulgeTexture },
    bulgeInverseExtent: { value: new Vector3(...bulgeLutExtent.map(value => 1 / value) as [number, number, number]) },
    bulgeUvScale: { value: new Vector3(...bulgeLutSize.map(value => (value - 1) / value) as [number, number, number]) },
    bulgeUvOffset: { value: new Vector3(...bulgeLutSize.map(value => .5 / value) as [number, number, number]) },
    broadNoise: { value: broadNoiseTexture },
    broadNoiseMin: { value: new Vector3(...broadNoiseMin) },
    broadNoiseInverseSize: { value: new Vector3(...broadNoiseSize.map(value => 1 / value) as [number, number, number]) },
    radialDensity: { value: radialTexture },
    radialLutUv: { value: new Vector2((radialLutSize - 1) / (radialLutSize * radialLutRadius), .5 / radialLutSize) },
    barLaneDensity: { value: laneTexture },
    barLaneExtent: { value: new Vector2(...barLutExtent) },
    barLaneUvScale: { value: new Vector2((barLutWidth - 1) / (2 * barLutWidth), (barLutHeight - 1) / (2 * barLutHeight)) },
    formationRegions: { value: formationTexture },
    formationSpan: { value: new Vector3(...grid.span) },
    spiralArms: { value: armTexture },
    inverseArmSpan: { value: .5 / armMapRadius },
    armTexelsPerLightYear: { value: .5 * armMapSize / armMapRadius },
  };
  const reference = { value: new Vector3(...solarReference) };
  const positions: number[] = [];
  const styles: number[] = [];
  for (const star of backgroundStars) {
    positions.push(...star.direction);
    styles.push(star.size, star.tone, 0);
  }
  for (const star of dust) {
    positions.push(...star.position);
    styles.push(star.size, star.tone, star.central ? 2 : 1);
  }
  const catalogOffset = positions.length / 3;
  for (const star of catalogStars) {
    positions.push(...star.position);
    styles.push(star.magnitude, star.temperature, 3);
  }
  const referenceIndices = new Float32Array(positions.length / 3);
  for (let i = 0; i < catalogStars.length; i++) referenceIndices[catalogOffset + i] = i;

  // The reference observer and catalog positions are immutable. Bake the
  // normalized dust column with the same vertex-stage integration as the
  // live shader, so texture LOD and high/low position splitting are unchanged.
  const referenceWidth = Math.max(1, Math.min(1024, catalogStars.length, renderer.capabilities.maxTextureSize));
  const referenceHeight = Math.max(1, Math.ceil(catalogStars.length / referenceWidth));
  const referenceSize = { value: new Vector2(referenceWidth, referenceHeight) };
  const referenceTarget = new WebGLRenderTarget(referenceWidth, referenceHeight, {
    depthBuffer: false, stencilBuffer: false, minFilter: NearestFilter, magFilter: NearestFilter, generateMipmaps: false,
  });
  const referenceMap = { value: referenceTarget.texture };
  const referenceScene = new Scene();
  const referenceCamera = new OrthographicCamera();
  const referenceGeometry = new BufferGeometry();
  const catalogPositions = positions.slice(catalogOffset * 3);
  referenceGeometry.setAttribute('position', new Float32BufferAttribute(catalogPositions, 3));
  referenceGeometry.setAttribute('positionLow', new Float32BufferAttribute(catalogPositions.map(value => value - Math.fround(value)), 3));
  referenceGeometry.setAttribute('referenceIndex', new Float32BufferAttribute(referenceIndices.subarray(catalogOffset), 1));
  const referenceMaterial = new ShaderMaterial({
    uniforms: { ...medium, reference, referenceSize },
    depthTest: false, depthWrite: false, toneMapped: false,
    vertexShader: /* glsl */ `
      attribute vec3 positionLow;
      attribute float referenceIndex;
      uniform vec3 reference;
      uniform vec2 referenceSize;
      varying vec2 encodedColumn;
      ${galacticMedium}
      void main() {
        vec3 fromReference = (position - reference) + positionLow;
        float distance = length(fromReference);
        float column = distance > 0.0
          ? dustColumnToStar(reference, fromReference / distance, distance, referenceColumnRange) : 0.0;
        encodedColumn = encodeReferenceColumn(column);
        vec2 cell = vec2(mod(referenceIndex, referenceSize.x), floor(referenceIndex / referenceSize.x));
        gl_Position = vec4(2.0 * (cell + 0.5) / referenceSize - 1.0, 0.0, 1.0);
        gl_PointSize = 1.0;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 encodedColumn;
      void main() { gl_FragColor = vec4(encodedColumn, 0.0, 1.0); }
    `,
  });
  const referencePoints = new Points(referenceGeometry, referenceMaterial);
  referencePoints.frustumCulled = false;
  referenceScene.add(referencePoints);
  let referenceReady = false;

  function bakeReferenceTransmission() {
    if (referenceReady) return;
    const previous = renderer.getRenderTarget();
    const face = renderer.getActiveCubeFace();
    const level = renderer.getActiveMipmapLevel();
    try {
      renderer.setRenderTarget(referenceTarget);
      renderer.render(referenceScene, referenceCamera);
    } finally {
      renderer.setRenderTarget(previous, face, level);
    }
    referenceReady = true;
  }

  const pointsGeometry = new BufferGeometry();
  pointsGeometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  pointsGeometry.setAttribute('positionLow', new Float32BufferAttribute(positions.map(value => value - Math.fround(value)), 3));
  pointsGeometry.setAttribute('style', new Float32BufferAttribute(styles, 3));
  pointsGeometry.setAttribute('referenceIndex', new Float32BufferAttribute(referenceIndices, 1));
  // A camera rotation does not change the optical path from an observer to a star.
  // Bake at the same precision and shader stage as the live calculation, only
  // after the observer has stayed at the same position for several draws.
  const observerWidth = Math.min(1024, positions.length / 3, renderer.capabilities.maxTextureSize);
  const observerHeight = Math.ceil(positions.length / 3 / observerWidth);
  const observerSize = { value: new Vector2(observerWidth, observerHeight) };
  // A 24-bit column in RGBA8 reconstructs all RGB transmission channels.
  // Retain a small LRU of exact observer positions (no spatial rounding).
  // RGBA8 is renderable on every supported WebGL2 device.
  const observerCache: { target: WebGLRenderTarget; position?: Vec3 }[] =
    observerHeight <= renderer.capabilities.maxTextureSize
      ? Array.from({ length: 3 }, () => ({
        target: new WebGLRenderTarget(observerWidth, observerHeight, {
          depthBuffer: false, stencilBuffer: false,
          minFilter: NearestFilter, magFilter: NearestFilter, generateMipmaps: false,
        }),
      })) : [];
  const observerTransmissionMap = { value: observerCache[0]?.target.texture ?? null as Texture | null };
  const observerTransmissionReady = { value: false };
  const observerScene = new Scene();
  const observerMaterial = new ShaderMaterial({
    uniforms: { ...medium, origin, originLow, observerSize },
    depthTest: false, depthWrite: false, toneMapped: false,
    vertexShader: /* glsl */ `
      attribute vec3 style;
      attribute vec3 positionLow;
      uniform vec3 origin;
      uniform vec3 originLow;
      uniform vec2 observerSize;
      varying vec3 cachedColumn;
      ${galacticMedium}

      void main() {
        bool isBackground = style.z < 0.5;
        vec3 offset = isBackground ? position : (position - origin) + (positionLow - originLow);
        float distance = length(offset);
        vec3 direction = offset / max(distance, 0.000001);
        float column = distance > 0.0
          ? dustColumnToStar(origin, direction, isBackground ? 1.0e20 : distance, observerColumnRange) : 0.0;
        cachedColumn = encodeObserverColumn(column);
        int width = int(observerSize.x);
        ivec2 cell = ivec2(gl_VertexID % width, gl_VertexID / width);
        gl_Position = vec4(2.0 * (vec2(cell) + 0.5) / observerSize - 1.0, 0.0, 1.0);
        gl_PointSize = 1.0;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 cachedColumn;
      void main() { gl_FragColor = vec4(cachedColumn, 1.0); }
    `,
  });
  const observerPoints = new Points(pointsGeometry, observerMaterial);
  observerPoints.frustumCulled = false;
  observerScene.add(observerPoints);
  let observerPosition: Vec3 | undefined;
  let stableObserverDraws = 0;

  function bakeObserverTransmission() {
    const slot = observerCache[0];
    if (!slot || !observerPosition || observerTransmissionReady.value || stableObserverDraws < 3) return;
    const previous = renderer.getRenderTarget();
    const face = renderer.getActiveCubeFace();
    const level = renderer.getActiveMipmapLevel();
    try {
      slot.position = undefined;
      renderer.setRenderTarget(slot.target);
      renderer.render(observerScene, referenceCamera);
    } finally {
      renderer.setRenderTarget(previous, face, level);
    }
    slot.position = observerPosition;
    observerCache.push(observerCache.shift()!);
    observerTransmissionMap.value = slot.target.texture;
    observerTransmissionReady.value = true;
  }

  const catalogBake = { value: false };
  const catalogSize = { value: new Vector2(1024, Math.max(1, Math.ceil(positions.length / (3 * 1024)))) };
  const pointsMaterial = new ShaderMaterial({
    uniforms: {
      ...medium, origin, originLow, galaxyToView, pixelRatio, pointClipMargin, panorama, radianceScale, pointGain, reference,
      referenceMap, referenceSize, observerTransmissionMap, observerTransmissionReady, observerSize, catalogBake, catalogSize,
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
      attribute float referenceIndex;
      uniform sampler2D referenceMap;
      uniform vec2 referenceSize;
      uniform highp sampler2D observerTransmissionMap;
      uniform bool observerTransmissionReady;
      uniform vec2 observerSize;
      uniform vec3 origin;
      uniform vec3 originLow;
      uniform mat3 galaxyToView;
      uniform float pixelRatio;
      uniform vec2 pointClipMargin;
      uniform bool catalogBake;
      uniform vec2 catalogSize;
      varying vec3 pointStyle;
      uniform vec3 reference;
      varying vec3 transmission;
      varying float fluxScale;
      ${galacticMedium}

      void main() {
        bool isBackground = style.z < 0.5;
        // Rebase before rotating to preserve sub-light-year detail near a system.
        vec3 offset = isBackground ? position : (position - origin) + (positionLow - originLow);
        if (!catalogBake) {
          gl_Position = projectionMatrix * vec4(galaxyToView * offset, isBackground ? 0.0 : 1.0);
          // An infinitely distant direction has no finite depth to clip against.
          if (isBackground) gl_Position.z = 0.0;
          // Keep sprites that can overlap the viewport edge on implementations with guard bands.
          vec3 bounds = gl_Position.w * vec3(1.0 + pointClipMargin, 1.0);
          if (any(greaterThan(abs(gl_Position.xyz), bounds))) {
            gl_PointSize = 1.0;
            return;
          }
        }
        float distance = length(offset);
        vec3 direction = offset / max(distance, 0.000001);
        if (catalogBake) {
          int width = int(catalogSize.x);
          ivec2 cell = ivec2(gl_VertexID % width, gl_VertexID / width);
          gl_Position = vec4(2.0 * (vec2(cell) + 0.5) / catalogSize - 1.0, 0.0, 1.0);
        }
        // Background light travels through the full galactic volume along this ray.
        if (observerTransmissionReady) {
          int width = int(observerSize.x);
          transmission = decodeObserverTransmission(texelFetch(observerTransmissionMap,
            ivec2(gl_VertexID % width, gl_VertexID / width), 0).rgb);
        } else {
          transmission = attenuationToStar(origin, direction, isBackground ? 1.0e20 : distance);
        }
        float size = style.x + 0.75;
        fluxScale = 1.0;
        pointStyle = style;
        if (style.z > 2.5) {
          vec3 fromReference = (position - reference) + positionLow;
          float referenceDistance = length(fromReference);
          float relativeDistance = referenceDistance / max(distance, 0.05);
          // Catalog magnitudes already include extinction towards the reference observer.
          vec2 cell = vec2(mod(referenceIndex, referenceSize.x), floor(referenceIndex / referenceSize.x));
          vec3 measuredTransmission = decodeReferenceTransmission(texture2D(referenceMap, (cell + 0.5) / referenceSize).rg);
          transmission /= max(measuredTransmission, vec3(0.04));
          float flux = exp2(-1.32877 * (style.x - 2.8)) * relativeDistance * relativeDistance;
          pointStyle.x = min(flux, 40.0);
          size = 1.2 + 0.82 * log2(1.0 + pointStyle.x);
        } else if (style.z > 0.5) {
          // Each point stands for an unresolved population with a bounded physical extent.
          float distanceScale = 30000.0 / sqrt(distance * distance + 10000.0 * 10000.0);
          fluxScale = distanceScale * distanceScale;
        }
        gl_PointSize = catalogBake ? 1.0 : max(1.0, size * pixelRatio);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float radianceScale;
      uniform bool catalogBake;
      uniform float pointGain;
      ${encodeStarRadiance}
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
          color = mix(vec3(1.0, 0.79, 0.53), vec3(0.62, 0.78, 1.0), smoothstep(.18, .92, tone));
          light = 0.10 + tone * 0.48 + 1.35 * smoothstep(.96, 1.0, tone);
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
        vec3 radiance = transmission * color * light * fluxScale;
        gl_FragColor = catalogBake ? encodeStarColor(radiance) : vec4(radiance * pointGain * radianceScale, falloff);
      }
    `,
  });
  const starVisibility = createStarVisibility(positions, backgroundStars.length);
  const visibleGeometry = new BufferGeometry();
  for (const name of Object.keys(pointsGeometry.attributes)) {
    visibleGeometry.setAttribute(name, pointsGeometry.getAttribute(name));
  }
  // Indexed POINTS keeps gl_VertexID equal to the original star index,
  // so observer/reference atlas lookup and additive draw order are unchanged.
  const visibleIndices = new BufferAttribute(starVisibility.indices, 1).setUsage(DynamicDrawUsage);
  visibleGeometry.setIndex(visibleIndices);
  let visibleStarCount = starVisibility.count;
  const dots = new Points(pointsGeometry, pointsMaterial);
  function cullStars(frame: GalaxyFrame) {
    const result = starVisibility.select(camera.projectionMatrix.elements, galaxyToView.value.elements,
      frame.position, [pointClipMargin.value.x, pointClipMargin.value.y]);
    visibleStarCount = result.count;
    if (result.indexed) {
      if (result.changed) {
        visibleIndices.clearUpdateRanges();
        visibleIndices.addUpdateRange(0, result.count);
        visibleIndices.needsUpdate = true;
      }
      visibleGeometry.setDrawRange(0, result.count);
      dots.geometry = visibleGeometry;
    } else dots.geometry = pointsGeometry;
  }
  dots.frustumCulled = false;
  scene.add(dots);

  const catalogScene = new Scene();
  const catalogMaterial = new ShaderMaterial({
    uniforms: { ...pointsMaterial.uniforms, catalogBake: { value: true } },
    vertexShader: pointsMaterial.vertexShader, fragmentShader: pointsMaterial.fragmentShader,
    depthTest: false, depthWrite: false, toneMapped: false,
  });
  const catalogPoints = new Points(pointsGeometry, catalogMaterial);
  catalogPoints.frustumCulled = false;
  catalogScene.add(catalogPoints);
  const lensedStars = createLensedStarCatalog(renderer, positions, styles, solarReference, (position, output) => {
    bakeReferenceTransmission();
    placeObserver(...position);
    const previous = renderer.getRenderTarget();
    const face = renderer.getActiveCubeFace();
    const level = renderer.getActiveMipmapLevel();
    try {
      renderer.setRenderTarget(output);
      renderer.render(catalogScene, referenceCamera);
    } finally {
      renderer.setRenderTarget(previous, face, level);
    }
  });

  // One oversized fullscreen triangle avoids duplicated fragment quads
  // at a two-triangle diagonal in the expensive volume pass.
  const volumeGeometry = new BufferGeometry();
  volumeGeometry.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  const volumeSamples = { value: 96 };
  const reuseVolumeHistory = { value: false };
  const volumeReuseSource = { value: null as Texture | null };
  const historyProjection = { value: new Matrix4() };
  const historyInverseProjection = { value: new Matrix4() };
  const historyWorldToView = { value: new Matrix3() };
  const historySize = { value: new Vector2(1, 1) };
  const historyObserver = { value: new Vector3() };
  const historyDelta = { value: new Vector3() };
  const historyTranslated = { value: false };
  // Stage 1 integrates a packed checkerboard (one invocation per retained
  // pixel); stage 2 reconstructs or directly integrates each missing pixel.
  const volumePath = { value: 0 };
  const checkerSize = { value: new Vector2(1, 1) };
  const volumeMaterial = new ShaderMaterial({
    defines: { PACKED_SKY: halfFloat ? 0 : 1 },
    uniforms: { ...medium, origin, projectionToView, viewToGalaxy, panorama, volumeSamples,
      volumePath, volumeReuseSource, historyProjection, historyInverseProjection, historyWorldToView, historySize, historyObserver, historyDelta, historyTranslated,
      checkerSize },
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
      uniform bool panorama;
      uniform int volumeSamples;
      uniform int volumePath;
      uniform highp sampler2D volumeReuseSource;
      uniform mat4 historyProjection;
      uniform mat4 historyInverseProjection;
      uniform mat3 historyWorldToView;
      uniform vec2 historySize;
      uniform vec3 historyObserver;
      uniform vec3 historyDelta;
      uniform bool historyTranslated;
      uniform vec2 checkerSize;
      varying vec2 screenPoint;
      ${galacticMedium}
      #if PACKED_SKY == 1
        ${encodeStarRadiance}
        ${samplePackedRadiance}
      #endif

      vec3 historyTexel(ivec2 cell) {
        vec4 stored = texelFetch(volumeReuseSource, cell, 0);
        #if PACKED_SKY == 1
          return decodePackedRadiance(stored);
        #else
          return stored.rgb;
        #endif
      }

      vec3 historyDirection(vec2 screen) {
        return normalize((historyInverseProjection * vec4(screen, 0.0, 1.0)).xyz);
      }

      // Use the angular midpoint of the entire current ellipsoid chord,
      // not an invented opaque surface depth. A translated ray can only
      // reuse history if the full chord projects within a subpixel cone.
      // This is a bounded geometric approximation, not an error proof
      // for arbitrary density fields; the radiance contrast gate follows.
      bool translatedHistoryRay(vec3 ray, float pixelAngle, out vec3 oldRay,
        out vec2 currentDepth, out vec2 oldDepth) {
        currentDepth = galaxyInterval(origin, ray, 850000.0);
        if (currentDepth.x <= 0.0 || currentDepth.y <= currentDepth.x
          || currentDepth.y >= 849999.0 || length(historyDelta) > 0.015 * currentDepth.x
          || abs(ray.y) < 0.2) return false;
        vec3 a = historyDelta + ray * currentDepth.x;
        vec3 b = historyDelta + ray * currentDepth.y;
        oldDepth = vec2(length(a), length(b));
        vec3 nearRay = a / oldDepth.x, farRay = b / oldDepth.y;
        oldRay = normalize(nearRay + farRay);
        if (max(length(nearRay - oldRay), length(farRay - oldRay)) > 0.15 * pixelAngle
          || abs(oldRay.y) < 0.2) return false;
        vec2 previousSpan = galaxyInterval(historyObserver, oldRay, 850000.0);
        if (previousSpan.x <= 0.0 || previousSpan.y <= previousSpan.x || previousSpan.y >= 849999.0) return false;
        return abs((previousSpan.y - previousSpan.x) / (currentDepth.y - currentDepth.x) - 1.0) <= 0.005;
      }

      // Only a freshly integrated frame is a source. Reject disoccluded
      // edges, mismatched physical footprints and contrast; integrate all
      // rejected pixels at the current observer.
      bool tryVolumeHistory(vec3 ray, float pixelAngle, out vec3 radiance) {
        vec3 oldRay = ray;
        vec2 currentDepth, oldDepth;
        if (historyTranslated && !translatedHistoryRay(ray, pixelAngle, oldRay, currentDepth, oldDepth)) return false;
        vec4 clip = historyProjection * vec4(historyWorldToView * oldRay, 0.0);
        if (clip.w <= 0.0) return false;
        vec2 screen = clip.xy / clip.w;
        vec2 uv = 0.5 + 0.5 * screen;
        vec2 border = 1.5 / historySize;
        if (any(lessThan(uv, border)) || any(greaterThan(uv, 1.0 - border))) return false;
        vec3 direction = historyDirection(screen);
        vec2 spacing = 2.0 / historySize;
        vec2 coordinate = uv * historySize - 0.5;
        ivec2 cell = ivec2(floor(coordinate));
        if (historyTranslated) spacing *= vec2(1 - 2 * (cell.x % 2), 1 - 2 * (cell.y % 2));
        float oldAngle = max(length(historyDirection(screen + vec2(spacing.x, 0.0)) - direction),
          length(historyDirection(screen + vec2(0.0, spacing.y)) - direction));
        if (historyTranslated) {
          vec2 footprintRatio = oldAngle * oldDepth / (max(pixelAngle, 1.0e-12) * currentDepth);
          if (any(greaterThan(abs(footprintRatio - 1.0), vec2(0.03)))) return false;
        } else if (abs(oldAngle - pixelAngle) > 0.06 * max(pixelAngle, oldAngle)) return false;
        vec3 a = historyTexel(cell);
        vec3 b = historyTexel(cell + ivec2(1, 0));
        vec3 c = historyTexel(cell + ivec2(0, 1));
        vec3 d = historyTexel(cell + ivec2(1, 1));
        vec3 lo = min(min(a, b), min(c, d));
        vec3 hi = max(max(a, b), max(c, d));
        vec3 spread = hi - lo;
        float contrast = max(spread.r, max(spread.g, spread.b));
        float peak = max(hi.r, max(hi.g, hi.b));
        if (historyTranslated) {
          if (any(greaterThan(spread, 0.04 * hi + 1.0e-12))) return false;
        } else if (contrast > 0.12 * peak + 1.0e-12) return false;
        vec2 weight = fract(coordinate);
        radiance = mix(mix(a, b, weight.x), mix(c, d, weight.x), weight.y);
        return true;
      }

      vec3 volumeRay(vec2 screen) {
        if (panorama) {
          float longitude = ${pi} * screen.x;
          float latitude = 0.5 * ${pi} * screen.y;
          return vec3(cos(latitude) * cos(longitude), sin(latitude), cos(latitude) * sin(longitude));
        }
        return viewToGalaxy * normalize((projectionToView * vec4(screen, 0.0, 1.0)).xyz);
      }

      vec4 encodeVolume(vec3 radiance) {
        #if PACKED_SKY == 1
          return encodeStarColor(radiance);
        #else
          // Private volume alpha marks nonempty samples, not stellar
          // coverage. The sky composite always writes zero HDR alpha.
          return vec4(radiance, any(greaterThan(radiance, vec3(0.0))) ? 1.0 : 0.0);
        #endif
      }

      vec3 decodeVolume(vec4 stored) {
        #if PACKED_SKY == 1
          return decodePackedRadiance(stored);
        #else
          return stored.rgb;
        #endif
      }

      vec4 checkerTexel(ivec2 cell) {
        return texelFetch(volumeReuseSource, ivec2(cell.x / 2, cell.y), 0);
      }

      // Missing samples are reconstructed only where all four directly
      // integrated neighbours agree. Edges and strong gradients are
      // integrated at the original coordinates instead of extrapolating.
      bool reconstructChecker(ivec2 cell, out vec3 radiance) {
        ivec2 size = ivec2(checkerSize);
        if (any(lessThanEqual(cell, ivec2(0))) || any(greaterThanEqual(cell, size - 1))) return false;
        vec3 a = decodeVolume(checkerTexel(cell + ivec2(-1, 0)));
        vec3 b = decodeVolume(checkerTexel(cell + ivec2(1, 0)));
        vec3 c = decodeVolume(checkerTexel(cell + ivec2(0, -1)));
        vec3 d = decodeVolume(checkerTexel(cell + ivec2(0, 1)));
        vec3 low = min(min(a, b), min(c, d));
        vec3 high = max(max(a, b), max(c, d));
        // A small relative threshold in EACH colour channel avoids
        // smoothing a faint spectral feature next to a bright continuum.
        if (any(greaterThan(high - low, high * 0.04 + 1e-12))) return false;
        radiance = 0.25 * (a + b + c + d);
        return true;
      }

      void main() {
        vec2 screen = screenPoint;
        vec3 radiance;
        ivec2 cell = ivec2(gl_FragCoord.xy);
        if (volumePath == 3) {
          if ((cell.x + cell.y) % 2 == 0) {
            gl_FragColor = checkerTexel(cell);
            return;
          }
          if (reconstructChecker(cell, radiance)) {
            gl_FragColor = encodeVolume(radiance);
            return;
          }
        }
        if (volumePath == 2) {
          cell.x = 2 * cell.x + (cell.y % 2);
          if (cell.x >= int(checkerSize.x)) { gl_FragColor = vec4(0.0); return; }
          screen = (vec2(cell) + 0.5) * (2.0 / checkerSize) - 1.0;
        }
        vec3 ray = volumeRay(screen);
        float pixelAngle;
        if (volumePath >= 2) {
          // Both passes use the FULL grid footprint, not the staggered
          // packed texture's derivatives. Match the 2x2 derivative quad.
          vec2 delta = 2.0 / checkerSize;
          vec2 signStep = vec2(1 - 2 * (cell.x % 2), 1 - 2 * (cell.y % 2));
          pixelAngle = max(length(volumeRay(screen + vec2(delta.x * signStep.x, 0.0)) - ray),
            length(volumeRay(screen + vec2(0.0, delta.y * signStep.y)) - ray));
        } else {
          pixelAngle = max(length(dFdx(ray)), length(dFdy(ray)));
        }
        if (volumePath != 1 || !tryVolumeHistory(ray, pixelAngle, radiance))
          radiance = galaxyRadiance(origin, ray, pixelAngle, volumeSamples);
        gl_FragColor = encodeVolume(radiance);
      }
    `,
  });
  // One program for all four draw-uniform paths. The integrator and
  // reconstruction equations are shared without repeated driver compilation.
  const volume = new Mesh(volumeGeometry, volumeMaterial);
  volume.frustumCulled = false;
  volumeScene.add(volume);

  const createVolumeTarget = () => new WebGLRenderTarget(1, 1, {
    depthBuffer: false, ...(halfFloat ? { type: HalfFloatType } : { minFilter: NearestFilter, magFilter: NearestFilter }),
  });
  let volumeTarget = createVolumeTarget();
  let spareVolumeTarget = createVolumeTarget();
  let scratchAllocated = false;
  let usedCheckerboard = false;
  let historyFresh = false;
  const supportUpscale = { value: false };
  // The local observer is fixed in galactic coordinates while the camera
  // orbits and zooms. Store diffuse radiance by direction before exposure.
  const angularTarget = createVolumeTarget();
  angularTarget.texture.wrapS = RepeatWrapping;
  let angularObserver: Vec3 | undefined;
  let angularSamples = 0;
  let angularJob: { position: Vec3; samples: number; row: number } | undefined;
  const skyMaterial = new ShaderMaterial({
    defines: { PACKED_SKY: halfFloat ? 0 : 1 },
    uniforms: { source: { value: volumeTarget.texture }, radianceScale, skyGain, panorama, angularSky,
      origin, projectionToView, viewToGalaxy, inverseArmSpan: medium.inverseArmSpan, supportUpscale },
    depthTest: false,
    depthWrite: false,
    vertexShader: volumeMaterial.vertexShader,
    fragmentShader: /* glsl */ `
      uniform sampler2D source;
      uniform float radianceScale;
      uniform float skyGain;
      uniform bool panorama;
      uniform bool supportUpscale;
      uniform bool angularSky;
      uniform vec3 origin;
      uniform mat4 projectionToView;
      uniform mat3 viewToGalaxy;
      uniform float inverseArmSpan;
      varying vec2 screenPoint;
      ${galaxySupport}
      #if PACKED_SKY == 1
        ${encodeStarRadiance}
        ${samplePackedRadiance}
      #endif

      // Linear interpolation can leak light beyond the model's silhouette.
      // Only mixed occupied/empty neighbourhoods need the exact support
      // test. Interior radiance and the hardware bilinear fast path stay
      // unchanged. Do not invent a single surface depth for a volume.
      vec3 preserveSupport(vec3 radiance, float coverage) {
        if (!supportUpscale || coverage <= 0.0 || coverage >= 1.0) return radiance;
        vec3 ray = viewToGalaxy * normalize((projectionToView * vec4(screenPoint, 0.0, 1.0)).xyz);
        vec2 span = galaxyInterval(origin, ray, 850000.0);
        if (span.y <= span.x || missesRadialSupport(origin, ray, span, 0.5 / inverseArmSpan)) return vec3(0.0);
        return radiance;
      }

      void main() {
        vec2 uv = 0.5 + 0.5 * screenPoint;
        if (angularSky) {
          vec3 ray = viewToGalaxy * normalize((projectionToView * vec4(screenPoint, 0.0, 1.0)).xyz);
          uv = vec2(0.5 + atan(ray.z, ray.x) / (2.0 * ${pi}), 0.5 + asin(clamp(ray.y, -1.0, 1.0)) / ${pi});
        }
        #if PACKED_SKY == 1
          float coverage;
          vec3 radiance = samplePackedSky(source, uv, panorama || angularSky, coverage);
          radiance = preserveSupport(radiance, coverage);
          if (panorama) {
            gl_FragColor = encodeStarColor(radiance);
          } else {
            // The shared-exponent sky is precise, but the compatibility
            // scene capture is sRGB8. Dither BEFORE this quantization, not
            // only after tone mapping. Stochastic rounding is unbiased
            // in code space and keeps exact black at zero.
            vec3 light = clamp(radiance * radianceScale * skyGain, 0.0, 1.0);
            vec3 encoded = mix(light * 12.92,
              1.055 * pow(light, vec3(1.0 / 2.4)) - 0.055,
              step(vec3(0.0031308), light));
            float noise = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
            vec3 quantized = floor(encoded * 255.0 + noise) / 255.0;
            vec3 decoded = mix(quantized / 12.92,
              pow((quantized + 0.055) / 1.055, vec3(2.4)),
              step(vec3(0.04045), quantized));
            gl_FragColor = vec4(decoded, 0.0);
          }
        #else
          float scale = panorama ? 1.0 : radianceScale * skyGain;
          vec4 sampled = texture2D(source, uv);
          gl_FragColor = vec4(preserveSupport(sampled.rgb, sampled.a) * scale, 0.0);
        #endif
      }
    `,
  });
  const sky = new Mesh(volumeGeometry, skyMaterial);
  sky.frustumCulled = false;
  scene.add(sky);

  let cachedView: { frame: GalaxyFrame; density: number; overview: boolean; pixelBudget: number; fixedObserver: boolean } | undefined;

  function renderVolume(width: number, height: number, overview = false,
    pixelBudget = overview ? 1_100_000 : 220000, reproject = false) {
    const previous = renderer.getRenderTarget();
    const face = renderer.getActiveCubeFace(), level = renderer.getActiveMipmapLevel();
    // Only the diffuse volume is reconstructed at a reduced grid. Point
    // sprites and all overlays still use the original capture resolution.
    const scale = Math.min(overview ? 1 : .70, Math.sqrt(pixelBudget / (width * height)));
    volumeSamples.value = pixelBudget < (overview ? 1_100_000 : 220000) ? 64 : 96;
    const targetWidth = Math.max(1, Math.round(width * scale));
    const targetHeight = Math.max(1, Math.round(height * scale));
    supportUpscale.value = !panorama.value && (targetWidth < width || targetHeight < height);
    // Reserve the additional pass for the lowest overview budget. No
    // checkerboard at high quality, in local skies, or in panoramas.
    const checker = overview && pixelBudget <= 110000 && targetWidth >= 4 && targetHeight >= 4;
    const useHistory = !checker && reproject && historyFresh && volumeTarget.width === targetWidth && volumeTarget.height === targetHeight;
    if (useHistory) {
      scratchAllocated = true;
      // Ping-pong: never sample the texture attached to the current output.
      const previousVolume = volumeTarget;
      volumeTarget = spareVolumeTarget;
      spareVolumeTarget = previousVolume;
      historySize.value.set(previousVolume.width, previousVolume.height);
    }
    // Keep the scratch only at a size that can be reused by the current
    // mode. Stationary full-quality views need no secondary allocation.
    if (!checker && !useHistory && scratchAllocated && (volumeSamples.value === 96
      || spareVolumeTarget.width !== targetWidth || spareVolumeTarget.height !== targetHeight)) {
      spareVolumeTarget.dispose();
      scratchAllocated = false;
    }
    volumeReuseSource.value = useHistory ? spareVolumeTarget.texture : null;
    reuseVolumeHistory.value = useHistory;
    historyFresh = false;
    usedCheckerboard = false;
    volumeTarget.setSize(targetWidth, targetHeight);
    try {
      if (checker) {
        checkerSize.value.set(targetWidth, targetHeight);
        // History and checkerboard never run in the same pass.
        spareVolumeTarget.setSize(Math.ceil(targetWidth / 2), targetHeight);
        scratchAllocated = true;
        volumePath.value = 2;
        volumeReuseSource.value = null;
        renderer.setRenderTarget(spareVolumeTarget);
        renderer.render(volumeScene, camera);
        volumeReuseSource.value = spareVolumeTarget.texture;
      }
      volumePath.value = checker ? 3 : useHistory ? 1 : 0;
      renderer.setRenderTarget(volumeTarget);
      renderer.render(volumeScene, camera);
      skyMaterial.uniforms.source.value = volumeTarget.texture;
      historyFresh = !useHistory && !checker;
      usedCheckerboard = checker;
    } finally {
      volumePath.value = 0;
      volumeReuseSource.value = null;
      renderer.setRenderTarget(previous, face, level);
    }
  }

  function angularRequirements(frame: GalaxyFrame, pixelBudget: number) {
    const { width, height } = frame;
    const scale = Math.min(.70, Math.sqrt(pixelBudget / (width * height)));
    const focal = height * scale / (2 * Math.tan(frame.verticalFov * Math.PI / 360));
    const maximum = Math.min(renderer.capabilities.maxTextureSize, halfFloat ? 2048 : 1536);
    const size = Math.min(maximum, Math.max(256, 256 * Math.ceil(2 * Math.PI * focal / 256)));
    return { size, samples: pixelBudget < 220000 ? 64 : 96 };
  }

  function sameAngularObserver(a: Vec3 | undefined, b: Vec3) {
    return !!a && a.every((value, i) => value === b[i]);
  }

  function angularReady(frame: GalaxyFrame, pixelBudget: number) {
    const { size, samples } = angularRequirements(frame, pixelBudget);
    return sameAngularObserver(angularObserver, frame.position)
      && angularTarget.width >= size && angularSamples === samples;
  }

  // Bake exact destination rays in small, even-row scissor strips. The full
  // viewport keeps ray coordinates and 2x2 derivative quads identical to
  // a single panorama pass. Do not publish an incomplete texture.
  function prepareAngularSky(frame: GalaxyFrame, pixelBudget: number, allowWork = true): 'ready' | 'pending' | 'completed' {
    if (angularReady(frame, pixelBudget)) return 'ready';
    if (!allowWork) return 'pending';
    const { size, samples } = angularRequirements(frame, pixelBudget);
    if (!angularJob || !sameAngularObserver(angularJob.position, frame.position)
      || angularJob.samples !== samples || angularTarget.width < size) {
      angularObserver = undefined;
      angularSamples = 0;
      angularTarget.setSize(size, size / 2);
      angularJob = { position: [...frame.position] as Vec3, samples, row: 0 };
    }
    const job = angularJob;
    const rows = Math.min(angularTarget.height - job.row,
      Math.max(2, 2 * Math.floor(32768 / angularTarget.width / 2)));
    const previous = renderer.getRenderTarget();
    const face = renderer.getActiveCubeFace(), level = renderer.getActiveMipmapLevel();
    // The panorama shader only uses origin, not the star observer cache.
    // Restore uniforms so a moving view can still render in this frame.
    const [x, y, z] = origin.value.toArray();
    const previousSamples = volumeSamples.value;
    const previousPanorama = panorama.value;
    const previousPath = volumePath.value;
    const previousSource = volumeReuseSource.value;
    origin.value.set(...job.position.map(Math.fround) as [number, number, number]);
    volumeSamples.value = job.samples;
    panorama.value = true;
    volumePath.value = 0;
    volumeReuseSource.value = null;
    angularTarget.scissor.set(0, job.row, angularTarget.width, rows);
    angularTarget.scissorTest = true;
    try {
      renderer.setRenderTarget(angularTarget);
      renderer.render(volumeScene, camera);
    } finally {
      angularTarget.scissorTest = false;
      origin.value.set(x, y, z);
      volumeSamples.value = previousSamples;
      panorama.value = previousPanorama;
      volumePath.value = previousPath;
      volumeReuseSource.value = previousSource;
      renderer.setRenderTarget(previous, face, level);
    }
    job.row += rows;
    if (job.row < angularTarget.height) return 'pending';
    angularObserver = job.position;
    angularSamples = job.samples;
    angularJob = undefined;
    return 'completed';
  }

  function sampleAngularSky() {
    skyMaterial.uniforms.source.value = angularTarget.texture;
    supportUpscale.value = true;
    historyFresh = false;
    reuseVolumeHistory.value = false;
    usedCheckerboard = false;
  }

  function placeObserver(x: number, y: number, z: number) {
    if (observerPosition?.[0] === x && observerPosition[1] === y && observerPosition[2] === z) return;
    observerPosition = [x, y, z];
    stableObserverDraws = 0;
    const hit = observerCache.findIndex(slot => slot.position?.[0] === x
      && slot.position[1] === y && slot.position[2] === z);
    observerTransmissionReady.value = hit >= 0;
    if (hit >= 0) {
      const [slot] = observerCache.splice(hit, 1);
      observerCache.push(slot);
      observerTransmissionMap.value = slot.target.texture;
    }
    origin.value.set(Math.fround(x), Math.fround(y), Math.fround(z));
    originLow.value.set(x - origin.value.x, y - origin.value.y, z - origin.value.z);
  }

  return {
    lensedStars,
    prepareResources: bakeReferenceTransmission,
    prepareAngularSky,
    shaderJobs() {
      const jobs = [{ name: '은하 성간 물질', compile: () => renderer.compileAsync(volumeScene, camera) }];
      jobs.push(
        { name: '은하', compile: () => renderer.compileAsync(scene, camera) },
        { name: '은하 기준 좌표', compile: () => renderer.compileAsync(referenceScene, referenceCamera) },
        { name: '항성 목록', compile: () => renderer.compileAsync(catalogScene, referenceCamera) },
      );
      if (observerCache.length) jobs.push({ name: '관측 위치', compile: () => renderer.compileAsync(observerScene, referenceCamera) });
      return jobs;
    },
    get volumeTargetBytes() { return (volumeTarget.width * volumeTarget.height
      + (scratchAllocated ? spareVolumeTarget.width * spareVolumeTarget.height : 0)) * (halfFloat ? 8 : 4); },
    get volumeSize() { return [volumeTarget.width, volumeTarget.height] as const; },
    get volumeSampleCount() { return volumeSamples.value; },
    get volumeReprojection() { return reuseVolumeHistory.value; },
    get volumeTranslatedReprojection() { return reuseVolumeHistory.value && historyTranslated.value; },
    get volumeCheckerboard() { return usedCheckerboard; },
    get volumeSupportUpscale() { return supportUpscale.value; },
    get submittedStars() { return visibleStarCount; },
    get totalStars() { return starVisibility.count; },
    draw(frame: GalaxyFrame, density: number, overview = false,
      pixelBudget = overview ? 1_100_000 : 220000, startup = false, fixedObserver = false) {
      bakeReferenceTransmission();
      placeObserver(...frame.position);
      if (observerCache.length && !observerTransmissionReady.value) {
        stableObserverDraws = startup ? 3 : stableObserverDraws + 1;
        bakeObserverTransmission();
      }
      const [x, y] = frame.center ?? [.5, .5];
      const useAngular = fixedObserver && angularReady(frame, pixelBudget);
      angularSky.value = useAngular;
      const last = cachedView;
      const sameView = last && last.density === density && last.overview === overview && last.pixelBudget === pixelBudget && last.fixedObserver === useAngular
        && last.frame.width === frame.width && last.frame.height === frame.height && last.frame.verticalFov === frame.verticalFov
        && (last.frame.center?.[0] ?? .5) === x && (last.frame.center?.[1] ?? .5) === y
        && frame.position.every((value, i) => value === last.frame.position[i])
        && frame.forward.every((value, i) => Math.abs(value - last.frame.forward[i]) < 1e-9)
        && frame.up.every((value, i) => Math.abs(value - last.frame.up[i]) < 1e-9);
      if (!sameView) {
        // Only performance passes may use history. For small translations
        // of exterior overview cameras, the shader additionally checks the
        // entire chord's parallax, physical footprint and length.
        const sameObserver = !!last && frame.position.every((value, i) => value === last.frame.position[i]);
        // A lower bound on Euclidean distance to the ellipsoid: multiply
        // the distance in scaled space by its shortest semiaxis.
        const clearance = (p: Vec3) => (Math.hypot(p[0] / 76000, p[1] / 14500, p[2] / 76000) - 1) * 14500;
        const translation = !!last && !sameObserver && overview
          && Math.abs(frame.forward[1]) > .2 && Math.abs(last.frame.forward[1]) > .2
          && Math.hypot(...frame.position.map((value, i) => value - last.frame.position[i]))
            <= .015 * Math.min(clearance(frame.position), clearance(last.frame.position));
        const reproject = !!last && historyFresh && (sameObserver || translation) && pixelBudget < (overview ? 1_100_000 : 220000)
          && last.pixelBudget === pixelBudget && last.overview === overview && last.density === density
          && last.frame.width === frame.width && last.frame.height === frame.height
          && last.frame.verticalFov === frame.verticalFov
          && frame.forward.reduce((sum, value, i) => sum + value * last.frame.forward[i], 0) > .99
          && frame.up.reduce((sum, value, i) => sum + value * last.frame.up[i], 0) > .99;
        historyTranslated.value = reproject && translation;
        if (reproject && last) {
          historyObserver.value.set(...last.frame.position);
          historyDelta.value.set(frame.position[0] - last.frame.position[0],
            frame.position[1] - last.frame.position[1], frame.position[2] - last.frame.position[2]);
          historyProjection.value.copy(camera.projectionMatrix);
          historyInverseProjection.value.copy(projectionToView.value);
          historyWorldToView.value.copy(galaxyToView.value);
        }
        panorama.value = false;
        pixelRatio.value = density;
        // The largest sprite is under six CSS pixels wide. Allow for pixel rounding.
        pointClipMargin.value.set(8 / frame.width, 8 / frame.height);
        camera.fov = frame.verticalFov;
        camera.setViewOffset(frame.width, frame.height, (.5 - x) * frame.width, (.5 - y) * frame.height, frame.width, frame.height);
        camera.position.set(...frame.position);
        camera.up.set(...frame.up);
        camera.lookAt(target.set(...frame.forward).add(camera.position));
        camera.updateMatrixWorld();
        galaxyToView.value.setFromMatrix4(camera.matrixWorldInverse);
        projectionToView.value.copy(camera.projectionMatrixInverse);
        viewToGalaxy.value.setFromMatrix4(camera.matrixWorld);
        cullStars(frame);
        if (useAngular) sampleAngularSky();
        else renderVolume(frame.width * density, frame.height * density, overview, pixelBudget, reproject);
        cachedView = { frame, density, overview, pixelBudget, fixedObserver: useAngular };
      }
      renderer.render(scene, camera);
    },
    drawPanorama(position: Vec3) {
      bakeReferenceTransmission();
      cachedView = undefined;
      historyFresh = false;
      historyTranslated.value = false;
      panorama.value = true;
      angularSky.value = false;
      pixelRatio.value = 1;
      placeObserver(...position);
      const output = renderer.getRenderTarget();
      renderVolume(output?.width ?? 2048, output?.height ?? 1024);
      // Only diffuse radiance belongs in the spherical background texture.
      dots.visible = false;
      try { renderer.render(scene, camera); }
      finally { dots.visible = true; }
    },
    dispose() {
      cachedView = undefined;
      referenceReady = false;
      observerPosition = undefined;
      stableObserverDraws = 0;
      observerTransmissionReady.value = false;
      for (const slot of observerCache) {
        slot.position = undefined;
        slot.target.dispose();
      }
      observerMaterial.dispose();
      referenceTarget.dispose();
      referenceGeometry.dispose();
      referenceMaterial.dispose();
      formationTexture.dispose();
      armTexture.dispose();
      radialTexture.dispose();
      laneTexture.dispose();
      broadNoiseTexture.dispose();
      bulgeTexture.dispose();
      historyFresh = false;
      reuseVolumeHistory.value = false;
      volumePath.value = 0;
      volumeReuseSource.value = null;
      volumeTarget.dispose();
      spareVolumeTarget.dispose();
      angularTarget.dispose();
      angularObserver = undefined;
      angularSamples = 0;
      angularJob = undefined;

      skyMaterial.dispose();
      visibleGeometry.dispose();
      pointsGeometry.dispose();
      pointsMaterial.dispose();
      catalogMaterial.dispose();
      lensedStars.dispose();
      volumeGeometry.dispose();
      volumeMaterial.dispose();
    },
  };
}
