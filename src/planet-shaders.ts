import { volumeTransportGLSL } from './engine/atmosphere/gpu-renderer';
import { tangentFraction } from './atmosphere-grid';
import { displacementScale } from './atmospheric-vortices';
import { thermalShader } from './thermal-radiance';
import { eclipseShader } from './eclipse';
import { ringResolution, stepsPerOctave, transmissionLayers } from './ring-profile';
import { terrainRelief } from './terrain';
import {terrainPageGrid,terrainPageRows,terrainPageFaceRows,terrainPageMinLevel,terrainPageLevel,terrainPageSize,terrainPageGutter,terrainPageStorageSize} from './engine/streaming/terrain-pages';
import { liquidReflectionShader } from './liquid-reflection';
import { terrainHorizonLookup } from './terrain-horizon';
import { cloudNoiseLookup } from './cloud-noise';
import { atmosphereColumnLookup } from './atmosphere-column';
import { maxScatteringShells, brunetonLookup } from './bruneton-atmosphere';
import { gasDeckGeometry, solarOptics } from './solar-transmission';
import { auroraShader } from './aurora-shader';
import { referenceSkyIrradiance } from './radiance-policy';
import type { AtmosphereLayer } from './space-scene';

// Classify physical media, not named planets or device tiers. The same
// definitions are used by live materials and catalogue warm-up.
export function atmosphereMediaDefines(layers: readonly AtmosphereLayer[]) {
  const auroras = layers.filter(layer => layer.kind === 'aurora');
  const hydrogen = auroras.filter(layer => layer.spectrum === 'hydrogen').length;
  return {
    ATMOSPHERE_CLOUDS: Number(layers.some(layer => layer.kind === 'cloud')),
    ATMOSPHERE_AURORAS: Number(auroras.length > 0),
    ATMOSPHERE_HYDROGEN: hydrogen === 0 ? 0 : hydrogen === auroras.length ? 1 : 2,
  };
}

// Group nearby layer counts into one program. Grow rather than truncate
// unusual atmospheres; the real count remains a per-body uniform.
export function atmosphereLayerCapacity(count: number) {
  if (!Number.isSafeInteger(count) || count < 0) throw new RangeError('Invalid atmosphere layer count');
  if (!count) return 0;
  let capacity = 4;
  while (capacity < count) capacity *= 2;
  return capacity;
}

// Three.js uploads the declared GLSL array length, including vector arrays.
// Fill unused slots explicitly; the shader never integrates these slots.
export function padAtmosphereLayers<T>(values: readonly T[], empty: () => T): T[] {
  const capacity = atmosphereLayerCapacity(values.length);
  return Array.from({ length: capacity }, (_, i) => i < values.length ? values[i] : empty());
}

// Only the inputs that affect a pass belong in its program cache key.
// Cloud shadows still index the original ordered layer arrays.
export function planetPassDefines(layers: readonly AtmosphereLayer[], giant: boolean,
  hasAtmosphere: boolean, diffuseAurora = false) {
  const media = atmosphereMediaDefines(layers);
  const gas = Number(giant), solar = Number(hasAtmosphere);
  const surface: Record<string, number> = {
    PLANET_TRANSPORT_ATLAS: 1, PLANET_GAS_GIANT: 0, USE_SOLAR_TRANSMISSION_TABLE: solar,
    ATMOSPHERE_LAYERS: media.ATMOSPHERE_CLOUDS ? atmosphereLayerCapacity(layers.length) : 0,
    ...(media.ATMOSPHERE_CLOUDS ? { ATMOSPHERE_RUNTIME_LAYERS: 1 } : {}),
    ATMOSPHERE_CLOUDS: media.ATMOSPHERE_CLOUDS,
  };
  const composite: Record<string, number> = { PLANET_TRANSPORT_ATLAS: 1, PLANET_GAS_GIANT: gas };
  const bake: Record<string, number> = {
    PLANET_GAS_GIANT: gas, USE_SOLAR_TRANSMISSION_TABLE: solar,
    ATMOSPHERE_LAYERS: atmosphereLayerCapacity(layers.length),
    ...(layers.length ? { ATMOSPHERE_RUNTIME_LAYERS: 1 } : {}), ...media,
    ...(diffuseAurora ? { DIFFUSE_AURORA: 1 } : {}),
  };
  return { surface, composite, bake };
}

export const vertexShader = /* glsl */ `
  varying vec3 viewPoint;
  varying vec3 localPoint;

  void main() {
    localPoint = position;
    vec4 vertexInView = modelViewMatrix * vec4(position, 1.0);
    viewPoint = vertexInView.xyz;
    gl_Position = projectionMatrix * vertexInView;
  }
`;

// Camera-facing conservative rectangle. Its perspective bound includes
// the nearest possible sphere depth and off-axis displacement. The fragment
// shader uses the same physical ray/optics as the tessellated sphere.
export const planetProxyVertexShader = /* glsl */ `
  varying vec3 viewPoint;
  varying vec3 localPoint;
  #ifdef PLANET_DECK_BATCH
    attribute vec4 deckCenterRadius;
    attribute float deckScaleHeight;
    flat varying vec3 centerInView;
    flat varying float bodyRadius;
    flat varying vec3 scaleHeights;
  #else
    uniform vec3 centerInView;
  #endif
  uniform bool perspective;
  uniform vec2 planetViewportSize;
  void main() {
    #ifdef PLANET_DECK_BATCH
      centerInView = deckCenterRadius.xyz;
      bodyRadius = deckCenterRadius.w;
      scaleHeights = vec3(deckScaleHeight, 1.0, 1.0);
      float radius = bodyRadius;
    #else
      float radius = length(modelViewMatrix[0].xyz);
    #endif
    float depth = -centerInView.z;
    vec2 extent = vec2(radius);
    if (perspective) extent *= (depth + abs(centerInView.xy)) / max(1e-8, depth - radius);
    // A one-pixel conservative guard covers rasterizer subpixel snapping.
    extent += (perspective ? depth : 1.0) * 2.0 /
      (abs(vec2(projectionMatrix[0][0], projectionMatrix[1][1])) * planetViewportSize);
    localPoint = position;
    viewPoint = centerInView + vec3(position.xy * extent, 0.0);
    gl_Position = projectionMatrix * vec4(viewPoint, 1.0);
  }
`;

export const planetViewRay = /* glsl */ `
  varying vec3 viewPoint;
  #ifdef PLANET_DECK_BATCH
    flat varying vec3 centerInView;
    flat varying float bodyRadius;
  #else
    uniform vec3 centerInView;
    uniform float bodyRadius;
  #endif
  uniform bool perspective;
  #ifdef PLANET_PROXY
    uniform mat4 planetProjection;
    uniform mat4 planetInverseProjection;
    uniform vec2 planetViewportSize;
  #endif

  struct ViewRay {
    vec3 towardCamera;
    vec3 closestPoint;
    float radialSquared;
  };

  ViewRay viewRay() {
    #ifdef PLANET_PROXY
      // Derive the exact pixel ray instead of interpolating a varying across
      // rasterizer-snapped quad vertices. This also handles off-axis views.
      vec2 ndc = 2.0 * gl_FragCoord.xy / planetViewportSize - 1.0;
      vec4 unprojected = planetInverseProjection * vec4(ndc, 0.0, 1.0);
      vec3 towardCamera = perspective ? normalize(-unprojected.xyz) : vec3(0.0, 0.0, 1.0);
      vec3 planePoint = perspective ? unprojected.xyz * (centerInView.z / unprojected.z)
        : vec3(unprojected.xy / unprojected.w, centerInView.z);
      vec3 point = (planePoint - centerInView) / bodyRadius;
    #else
      vec3 towardCamera = perspective ? normalize(-viewPoint) : vec3(0.0, 0.0, 1.0);
      vec3 point = (viewPoint - centerInView) / bodyRadius;
    #endif
    vec3 closestPoint = point - dot(point, towardCamera) * towardCamera;
    return ViewRay(towardCamera, closestPoint, dot(closestPoint, closestPoint));
  }

  #ifdef PLANET_PROXY
    vec3 sphereFront(ViewRay ray, float radius) {
      return ray.closestPoint + sqrt(max(0.0, radius * radius - ray.radialSquared)) * ray.towardCamera;
    }
    void writePlanetDepth(vec3 point) {
      vec4 clip = planetProjection * vec4(centerInView + bodyRadius * point, 1.0);
      gl_FragDepth = 0.5 + 0.5 * clip.z / clip.w;
    }
  #endif
`;

const sharedOptics = /* glsl */ `
  // Standalone shader consumers without explicit media definitions keep
  // the general path; production supplies the exact media classification.
  #ifndef ATMOSPHERE_CLOUDS
    #define ATMOSPHERE_CLOUDS 1
  #endif
  #ifndef ATMOSPHERE_AURORAS
    #define ATMOSPHERE_AURORAS 1
  #endif
  #ifndef ATMOSPHERE_HYDROGEN
    #define ATMOSPHERE_HYDROGEN 2
  #endif
  ${solarOptics}
  ${planetViewRay}
  const int MAX_SOLAR_LIGHTS = 2;
  uniform int solarCount;
  uniform vec3 sunDirection[MAX_SOLAR_LIGHTS];
  uniform vec3 sunlight[MAX_SOLAR_LIGHTS];
  #ifndef ATMOSPHERE_ATLAS_BAKE
    uniform vec3 bodySunDirection[MAX_SOLAR_LIGHTS];
    ${eclipseShader}
  #endif
  uniform float solarAngularRadius[MAX_SOLAR_LIGHTS];
  uniform float radianceScale;
  uniform float planetGain;
  vec3 safeCapturedRadiance(vec3 light) {
    return light * min(1.0, 16000.0 / max(1.0, max(light.r, max(light.g, light.b))));
  }
  uniform vec3 aerosolScattering;
  uniform vec3 aerosolAsymmetry;
  uniform vec3 emission;
  uniform vec3 diffuseAurora;
  uniform vec2 emissionLayer;
  ${brunetonLookup}
  uniform sampler2D terrain;
  uniform highp sampler2D solarTransmissionTable;
  uniform mat3 viewToBody;
  #ifndef ATMOSPHERE_ATLAS_BAKE
  uniform highp sampler2DArray ringTransmissionMap;
  uniform vec3 ringBounds;
  uniform float shadowPixelSize;
  // Project a ray toward the star onto the equator. Filter the same density
  // strip as the visible rings over the projected width of the stellar disk.
  float ringTransmission(vec3 p, int source) {
    if (ringBounds.y <= 0.) return 1.;
    vec3 toStar = bodySunDirection[source] - p * eclipseStar[source].x;
    float invDistance = inversesqrt(dot(toStar,toStar));
    vec3 sun = toStar * invDistance;
    float sine = eclipseStar[source].y * invDistance;
    float angle = sine * inversesqrt(max(1.e-8, 1. - sine*sine));
    // Even the limb of this source cannot cross the ring plane in range.
    float margin = shadowPixelSize + ringBounds.z;
    if (abs(p.y) > (ringBounds.y + length(p.xz)) * (abs(sun.y) + angle) + margin) return 1.;
    if (p.y * sun.y >= 0. && abs(sun.y) > angle) return 1.;
    float width = ringBounds.y - ringBounds.x;
    // Sample across the stellar disk in the direction of greatest radial
    // displacement. Intersect each ray separately at a grazing equinox.
    float signedMu = (sun.y < 0. ? -1. : 1.) * max(abs(sun.y), .00001);
    vec2 hit = p.xz - (p.y / signedMu) * sun.xz;
    vec3 gradient = vec3(hit.x, -dot(hit,sun.xz) / signedMu, hit.y);
    vec3 axis = gradient / max(length(gradient), 1.e-6);
    float transmission = 0.;
    // Gauss-Chebyshev quadrature of the second kind integrates stellar
    // chords with weight sqrt(1-x*x) across a uniformly bright disk.
    const float nodes[7] = float[7](-.92387953,-.70710678,-.38268343,0.,.38268343,.70710678,.92387953);
    for (int j = 0; j < 7; j++) {
      float x = nodes[j];
      float weight = .25 * (1. - x*x);
      vec3 ray = normalize(sun + axis * (x * angle));
      if (p.y * ray.y >= 0.) { transmission += weight; continue; }
      float mu = max(.00001, abs(ray.y));
      float distanceToPlane = abs(p.y) / mu;
      vec2 point = p.xz + distanceToPlane * ray.xz;
      float radius = length(point);
      float u = (radius - ringBounds.x) / width;
      if (radius < 1.e-6) { transmission += weight; continue; }
      float slope = abs(dot(point,ray.xz)) / (radius * mu);
      float chordStep = angle * distanceToPlane * .39269908 * sqrt(1. - x*x);
      float footprint = sqrt((shadowPixelSize*shadowPixelSize + chordStep*chordStep) * (1. + slope*slope)
        + ringBounds.z*ringBounds.z * slope*slope) / width;
      // Integrate coverage separately from optical depth. A clamped mip
      // sample at a grazing angle would turn the strip edges into hard steps.
      float span = max(footprint, 1.e-6);
      float coverage = (min(1., u + .5*span) - max(0., u - .5*span)) / span;
      if (coverage <= 0.) { transmission += weight; continue; }
      float lod = log2(max(1., min(1., footprint) * float(${ringResolution}) * .65));
      float layer = clamp(-log2(mu) * float(${stepsPerOctave}), 0., float(${transmissionLayers - 1}));
      float center = .5 * (max(0., u - .5*span) + min(1., u + .5*span));
      float low = textureLod(ringTransmissionMap, vec3(center,.5,floor(layer)), lod).r;
      float high = textureLod(ringTransmissionMap, vec3(center,.5,ceil(layer)), lod).r;
      transmission += weight * mix(1., mix(low, high, fract(layer)), clamp(coverage, 0., 1.));
    }
    return transmission;
  }
  #endif
  struct AtmosphereSample {
    vec3 light;
    vec3 transmission;
  };
`;

const mediaOptics = /* glsl */ `
  uniform vec3 deckReflectance;
  uniform float deckWeatherRow;
  uniform float flowRow;
  uniform float jetWaveNumber;

  uniform sampler2D weatherMap;
  uniform bool weatherReady;
  uniform bool cloudDetail;
  uniform vec2 cloudRotation;
  // Atlas width, rows per cloud layer, and total atlas height in texels.
  uniform vec3 weatherGrid;
  #if ATMOSPHERE_LAYERS > 0
    #ifdef ATMOSPHERE_RUNTIME_LAYERS
      uniform int atmosphereLayerCount;
    #else
      // Keep exact-size direct-tracing shader consumers compatible.
      #define atmosphereLayerCount ATMOSPHERE_LAYERS
    #endif
    uniform float weatherRows[ATMOSPHERE_LAYERS];
    uniform vec3 layerColors[ATMOSPHERE_LAYERS];
    uniform vec4 layerParameters[ATMOSPHERE_LAYERS];
    uniform mat3 bodyToMagnetic;
    uniform mat3 viewToMagnetic;
    uniform bool hydrogenAuroras[ATMOSPHERE_LAYERS];
    uniform float nitrogenYield[ATMOSPHERE_LAYERS];
    uniform vec3 upperColors[ATMOSPHERE_LAYERS];
    bool isHydrogenAurora(int layer) {
      #if ATMOSPHERE_HYDROGEN == 2
        return hydrogenAuroras[layer];
      #else
        return ATMOSPHERE_HYDROGEN == 1;
      #endif
    }
  #endif

  vec2 terrainUv(vec3 direction) {
    return vec2(atan(direction.x, direction.z) / 6.2831853,
      asin(clamp(-direction.y, -1.0, 1.0)) / 3.14159265 + 0.5);
  }

  vec2 weatherUv(vec2 uv, float row) {
    return vec2(uv.x + 0.5 / weatherGrid.x,
      (row + 0.5 + uv.y * (weatherGrid.y - 1.0)) / weatherGrid.z);
  }

  vec3 parcelDirection(vec3 direction, vec2 uv) {
    if (!weatherReady || flowRow < 0.0) return direction;
    vec3 packedFlow = textureLod(weatherMap,weatherUv(uv,flowRow),0.0).rgb;
    vec3 delta = (255.0*packedFlow-128.0)*${displacementScale / 127};
    return normalize(direction + vec3(delta.z,-delta.y,delta.x));
  }

  vec3 deepAlbedo(vec3 direction) {
    vec2 size = vec2(textureSize(terrain, 0));
    #ifdef SURV_VOLUME_GAS_BOUNDARY
      // Both the weather volume and deckPoint use longitude from +X
      // toward +Z and latitude increasing along +Y.
      vec2 origin=terrainUv(vec3(direction.z,-direction.y,direction.x));
      if(weatherReady){
        vec3 source=normalize(textureLod(weatherMap,weatherUv(origin,0.0),0.0).xyz);
        origin=terrainUv(vec3(source.z,-source.y,source.x));
      }
    #else
      vec2 uv = terrainUv(direction);
      vec2 origin = terrainUv(parcelDirection(direction,uv));
    #endif
    vec2 center = (origin * vec2(size.x, size.y-1.0) + 0.5) / size;
    vec3 base = sRGBTransferEOTF(textureLod(terrain, center, 0.0)).rgb;
    if (weatherReady && deckWeatherRow >= 0.0) {
      float particles = textureLod(weatherMap, weatherUv(origin, deckWeatherRow), 0.0).a;
      float change = (255.0 * particles - 128.0) / 127.0;
      base = mix(base, vec3(step(0.0, change)), abs(change));
    }
    return base * deckReflectance;
  }

  uniform float sampleQuality;

  float sunVisibility(float alongSun, float visibilityRadius, float horizonDip, int source) {
    if (gasGiant) return 1.0;
    float solarElevation = alongSun / visibilityRadius;
    return smoothstep(-solarAngularRadius[source], solarAngularRadius[source], solarElevation + horizonDip);
  }

  float solarTableRow(float radius) {
    #if USE_SOLAR_TRANSMISSION_TABLE == 1
      float minimum = minimumLookupRadius();
      float t = sqrt(clamp((radius - minimum) / (atmosphereRadius - minimum), 0.0, 1.0));
      return (0.5 + t * (solarTableSize.y - 1.0)) / solarTableSize.y;
    #else
      return 0.0;
    #endif
  }

  vec3 sunTransmission(float r2, float inverseRadius, float alongSun, float row) {
    #if USE_SOLAR_TRANSMISSION_TABLE == 0
      return integrateSolarTransmission(r2, alongSun);
    #else
      if (blockedByDeck(r2, alongSun)) return vec3(0.0);
      float mu = clamp(alongSun * inverseRadius, -1.0, 1.0);
      float x = 0.5 + 0.5 * sign(mu) * sqrt(abs(mu));
      return textureLod(solarTransmissionTable, vec2((0.5 + x * (solarTableSize.x - 1.0)) / solarTableSize.x, row), 0.0).rgb;
    #endif
  }

  #if ATMOSPHERE_LAYERS > 0

    #if ATMOSPHERE_CLOUDS == 1
    ${cloudNoiseLookup}

    vec3 rotatedCloudParcel(vec3 direction) {
      direction.xz = mat2(cloudRotation.x, cloudRotation.y, -cloudRotation.y, cloudRotation.x) * direction.xz;
      return direction;
    }

    vec3 cloudWeather(vec2 baseUv, vec3 rotatedParcel, int layer, float sampleHeight) {
      vec2 uv = weatherUv(baseUv, weatherRows[layer]);
      // The atlas has no mipmaps and is sampled inside divergent ray loops.
      vec3 weather = textureLod(weatherMap, uv, 0.0).rgb;
      // The detail perturbation of weather.g is bounded by +/- 0.11.
      // If even its highest possible cloud top is below this sample, the
      // original vertical profile is exactly zero. Avoid all noise reads.
      float maximumTop = mix(0.35, 1.0, min(1.0, weather.g + (cloudDetail ? 0.11 : 0.0)));
      if (weather.r <= 0.0 || sampleHeight >= maximumTop) return vec3(0.0);
      // Convert filtered reflected flux to a source per extinguished ray.
      // The ordered shell integral handles attenuation towards the camera.
      weather.b /= weather.r;
      if (cloudDetail && weather.r > 0.0) {
        // Stretch unresolved condensate along the flow. Warp longitude
        // continuously through the seam and taper the shear near the poles.
        float shear = float(gasGiant) * smoothstep(0.0, 12.0, jetWaveNumber);
        float a = shear * .24 * sin(rotatedParcel.y * jetWaveNumber);
        vec2 advected = mat2(cos(a),sin(a),-sin(a),cos(a)) * rotatedParcel.xz;
        vec3 parcel = vec3(advected.x, rotatedParcel.y*(1.0+2.0*shear), advected.y) + 32.0 * (layerParameters[layer].x - 1.0);
        float eddy = cloudNoise(parcel * 81.0);
        float wisps = cloudNoise(parcel * 227.0 + 1.8 * eddy);
        float detail = 0.68 * eddy + 0.32 * wisps - 0.5;
        // Optical-depth variability inside existing condensate. Modulate
        // transmittance rather than saturated coverage (and preserve clear sky).
        float column = -log(max(0.025, 1.0 - weather.r * layerParameters[layer].z));
        float thicknessFactor = exp(detail * 1.8);
        weather.r = clamp((1.0 - exp(-column * thicknessFactor)) / max(0.00001, layerParameters[layer].z), 0.0, 1.0);
        weather.g = clamp(weather.g + 0.22 * detail, 0.0, 1.0);
      }
      return weather;
    }

    #endif

    #if ATMOSPHERE_CLOUDS == 1 && !defined(ATMOSPHERE_ATLAS_BAKE)
    float cloudColumn(vec3 ground, int source) {
      if (!weatherReady) return 0.0;
      float column = 0.0;
      vec3 directionToSun = sunDirection[source];
      float towardSun = dot(ground, directionToSun);
      float groundSquared = dot(ground, ground);
      float impactSquared = groundSquared - towardSun * towardSun;
      vec3 bodyGround = viewToBody * ground;
      vec3 bodySun = bodySunDirection[source];
      for (int layer = 0; layer < atmosphereLayerCount; layer++) {
        vec4 parameters = layerParameters[layer];
        if (parameters.y >= 0.0 || parameters.z <= 0.0) continue;
        float radius = parameters.x + parameters.w * 0.45;
        float depth = -towardSun + sqrt(max(0.0, radius * radius - impactSquared));
        vec3 normal = normalize(bodyGround + depth * bodySun);
        vec3 origin = parcelDirection(normal,terrainUv(normal));
        vec2 uv = terrainUv(origin);
        vec3 parcel = cloudDetail ? rotatedCloudParcel(origin) : origin;
        float coverage = cloudWeather(uv, parcel, layer, -1.0).r;
        column += -log(max(0.025, 1.0 - coverage * parameters.z)) / max(0.2, dot(normal, bodySun));
      }
      return column;
    }
    #endif
  #endif

`;

const transportOpticsCommon = /* glsl */ `
  ${atmosphereColumnLookup}
  #if ATMOSPHERE_LAYERS > 0 && ATMOSPHERE_AURORAS == 1
    ${auroraShader}
  #endif
  // Dynamic media are sampled only inside their physical shells. The
  // static source integral is never recomputed at display resolution.
  struct ShellFrame {
    vec3 bodyClosest;
    vec3 bodySlope;
    vec2 sunBase;
    vec2 sunSlope;
    #if ATMOSPHERE_LAYERS > 0 && ATMOSPHERE_AURORAS == 1
      vec3 magneticClosest;
      vec3 magneticSlope;
    #endif
  };

  void dynamicShell(ViewRay ray,ShellFrame frame,float front,float back,
      out float cloudDepth,out vec3 dynamicLight,out vec3 cloudLight[MAX_SOLAR_LIGHTS]) {
    for(int i=0;i<MAX_SOLAR_LIGHTS;i++)cloudLight[i]=vec3(0.0);
    cloudDepth=0.0;dynamicLight=vec3(0.0);
    #if ATMOSPHERE_LAYERS > 0
      if(!weatherReady||front<=back)return;
      float midpoint=.5*(front+back),span=front-back;
      float midRadius=sqrt(max(1e-12,ray.radialSquared+midpoint*midpoint));
      bool activeLayers[ATMOSPHERE_LAYERS];
      int samples=0;
      #if ATMOSPHERE_AURORAS == 1
        vec2 magneticBack=(frame.magneticClosest+back*frame.magneticSlope).xz;
        vec2 magneticSpan=frame.magneticSlope.xz*span;
        float maxRadius=sqrt(ray.radialSquared+max(front*front,back*back));
        float footprint=auroraMinimumFootprint(magneticBack,magneticSpan,maxRadius);
      #endif
      for(int layer=0;layer<atmosphereLayerCount;layer++){
        activeLayers[layer]=false;
        vec4 p=layerParameters[layer];
        if(midRadius<=p.x||midRadius>=p.x+p.w||p.z<=0.0)continue;
        if(p.y<0.0){
          #if ATMOSPHERE_CLOUDS == 1
            activeLayers[layer]=true;
            // Two samples cover the low cloud-top profile even in normal
            // chords, up to four for grazing paths; static gas is baked.
            samples=max(samples,int(clamp(ceil(span/max(p.w,1e-6)*.75*sampleQuality),2.0,4.0)));
          #endif
        }else{
          #if ATMOSPHERE_AURORAS == 1
            if(!mayCrossAurora(footprint,p,isHydrogenAurora(layer)))continue;
            activeLayers[layer]=true;
            samples=max(samples,int(clamp(max(2.0,auroraLongitudeSamples(magneticBack+magneticSpan,magneticBack)*.5),2.0,12.0)));
          #endif
        }
      }
      if(samples==0)return;
      float ds=span/float(samples);
      // Use the actual sample count, bounded by the original safety cap.
      // A literal loop ceiling invites expansion of the entire media body.
      int sampleCount=min(samples,12);
      for(int j=0;j<sampleCount;j++){
        float z=front-(float(j)+.5)*ds;
        float r2=ray.radialSquared+z*z,r=sqrt(max(1e-12,r2));
        vec2 along=frame.sunBase+z*frame.sunSlope;
        vec2 normalSun=along/r;
        #if ATMOSPHERE_CLOUDS == 1
          vec3 direction=normalize(frame.bodyClosest+z*frame.bodySlope);
          vec3 origin=parcelDirection(direction,terrainUv(direction));
          vec2 uv=terrainUv(origin);
          vec3 parcel=cloudDetail?rotatedCloudParcel(origin):origin;
        #endif
        #if ATMOSPHERE_AURORAS == 1
          vec3 magnetic=normalize(frame.magneticClosest+z*frame.magneticSlope);
        #endif
        vec3 cloudSource[MAX_SOLAR_LIGHTS];
        for(int source=0;source<MAX_SOLAR_LIGHTS;source++)cloudSource[source]=vec3(0.0);
        bool illuminatedCloud=false;
        for(int layer=0;layer<atmosphereLayerCount;layer++){
          if(!activeLayers[layer])continue;
          vec4 p=layerParameters[layer];
          if(r<=p.x||r>=p.x+p.w)continue;
          if(p.y>=0.0){
            #if ATMOSPHERE_AURORAS == 1
              // Daylight changes contrast through scattered radiance and exposure.
              dynamicLight+=auroraEmission(magnetic,r,frame.magneticSlope*ds,layer)*ds;
            #endif
            continue;
          }
          #if ATMOSPHERE_CLOUDS == 1
            float h=(r-p.x)/p.w;
            vec3 weather=cloudWeather(uv,parcel,layer,h);
            if(weather.r<=0.0)continue;
            float top=mix(.35,1.0,weather.g);
            float profile=smoothstep(0.0,.22,h)*(1.0-smoothstep(top-.24,top,h));
            if(profile<=0.0)continue;
            float depth=-log(max(.025,1.0-weather.r*p.z));
            float optical=depth*profile*ds/(p.w*max(.12,top-.23));
            cloudDepth+=optical;
            illuminatedCloud=true;
            for(int source=0;source<solarCount;source++){
              float l=max(0.0,normalSun[source]);
              // The column albedo includes multiple scattering. Applying
              // Beer extinction through that column again darkens thick cores.
              cloudSource[source]+=layerColors[layer]*optical*l*weather.b;
              cloudLight[source]+=layerColors[layer]*optical*weather.b*sunlight[source]*diffuseIrradiance(r,normalSun[source]);
            }
          #endif
        }
        #if ATMOSPHERE_CLOUDS == 1
          if(illuminatedCloud){
            float row=solarTableRow(r),dip=gasGiant?0.0:sqrt(max(0.0,1.0-1.0/max(1.0,r2)));
            for(int source=0;source<solarCount;source++){
              float visibility=sunVisibility(along[source],max(1.0,r),dip,source);
              if(visibility>0.0)cloudLight[source]+=cloudSource[source]*sunTransmission(r2,1.0/r,along[source],row)*visibility*sunlight[source];
            }
          }
        #endif
      }
    #endif
  }

`;
const transportOptics = /* glsl */ `${transportOpticsCommon}
  // Keep each star separate from airglow and auroras. Sharp occlusion
  // boundaries are evaluated after reconstructing the smooth transport.
  AtmosphereSample traceAtmosphere(ViewRay ray,float back,out vec3 stellar[MAX_SOLAR_LIGHTS]) {
    for(int i=0;i<MAX_SOLAR_LIGHTS;i++)stellar[i]=vec3(0.0);
    AtmosphereSample result=AtmosphereSample(vec3(0.0),vec3(1.0));
    int count=scatteringShellCount;
    if(count<=0||ray.radialSquared>=atmosphereRadius*atmosphereRadius)return result;
    ShellFrame frame;
    frame.bodyClosest=viewToBody*ray.closestPoint;
    frame.bodySlope=viewToBody*ray.towardCamera;
    frame.sunBase=vec2(0.0);frame.sunSlope=vec2(0.0);
    #if ATMOSPHERE_LAYERS > 0 && ATMOSPHERE_AURORAS == 1
      frame.magneticClosest=viewToMagnetic*ray.closestPoint;
      frame.magneticSlope=viewToMagnetic*ray.towardCamera;
    #endif
    float impactRadius=sqrt(max(0.0,ray.radialSquared));
    float phasesR[MAX_SOLAR_LIGHTS];
    vec3 phasesM[MAX_SOLAR_LIGHTS];
    for(int source=0;source<MAX_SOLAR_LIGHTS;source++){
      phasesR[source]=0.0;
      phasesM[source]=vec3(0.0);
    }
    for(int source=0;source<solarCount;source++){
      frame.sunBase[source]=dot(ray.closestPoint,sunDirection[source]);
      frame.sunSlope[source]=dot(ray.towardCamera,sunDirection[source]);
      phasesR[source]=rayleighPhase(-frame.sunSlope[source]);
      phasesM[source]=miePhase(-frame.sunSlope[source],aerosolAsymmetry);
    }
    vec4 columnRay=viewColumnRay(ray.radialSquared);
    AtmosphereColumn previous=AtmosphereColumn(vec4(0.0),0.0);
    bool hitsGround=impactRadius<groundRadius();
    vec3 previousGasWeight=vec3(0.0),previousDeckWeight=vec3(0.0);
    bool firstInterval=true,previousCloud=false;
    // A shared endpoint contributes only when its foreground weight
    // changes. Adjacent clear intervals cancel that endpoint exactly.
    // Keep the original maximum, but let the uniform shell count bound
    // the loop directly rather than expanding all possible shell events.
    int eventCount=min(count,${maxScatteringShells})*2;
    for(int event=0;event<eventCount;event++){
      bool farSide=event>=count;
      if(farSide&&(back>=0.0||impactRadius<minimumLookupRadius()))break;
      int shell=farSide?event-count:count-1-event;
      float low=scatteringRadii[shell],high=scatteringRadii[shell+1];
      if(ray.radialSquared>=high*high)continue;
      float outer=sqrt(max(0.0,high*high-ray.radialSquared));
      float inner=sqrt(max(0.0,low*low-ray.radialSquared));
      float front=farSide?-inner:outer,end=farSide?-outer:inner;
      if(front<=end)continue;
      AtmosphereColumn next=viewColumnAt(columnRay,end);
      vec4 integrated=max(vec4(0.0),(farSide?-1.0:1.0)*(next.optical-previous.optical))*columnRay.w;
      float glow=max(0.0,(farSide?-1.0:1.0)*(next.airglow-previous.airglow))*columnRay.w*emissionLayer.y;
      previous=next;
      float deckDepth=gasGiant?integrated.a:0.0;
      vec3 tau=extinction(integrated.rgb*scaleHeights)+vec3(deckDepth);
      vec3 clearThrough=exp(-tau);
      bool terminal=(farSide&&shell==count-1)||(hitsGround&&shell==0);
      float cloudDepth;vec3 dynamicLight,cloudLight[MAX_SOLAR_LIGHTS];
      dynamicShell(ray,frame,front,end,cloudDepth,dynamicLight,cloudLight);
      bool hasCloud=cloudDepth>0.0;
      vec3 through=hasCloud?clearThrough*exp(-cloudDepth):clearThrough;
      vec3 localEmission=dynamicLight+emission*glow;
      #ifdef DIFFUSE_AURORA
      if(glow>0.0 && any(greaterThan(diffuseAurora,vec3(0.0)))) {
        // Broad irregular precipitation without a dipolar footprint.
        vec3 n=frame.bodyClosest+.5*(front+end)*frame.bodySlope;
        float precipitation=smoothstep(-.48,.66,n.x*n.y*3.0+n.z-.35*n.x);
        localEmission+=diffuseAurora*(glow*precipitation);
      }
      #endif
      vec3 weight=vec3(1.0),clearWeight=vec3(1.0);
      if(hasCloud||any(greaterThan(localEmission,vec3(0.0)))){
        weight=sourceWeight(tau+vec3(cloudDepth),through);
        if(hasCloud)clearWeight=weight/max(sourceWeight(tau,clearThrough),vec3(1e-8));
      }
      vec3 gasWeight=result.transmission*clearWeight;
      vec3 deckWeight=vec3(0.0);
      if(gasGiant){
        // A textured deck changes the endpoint weight even in clear gas.
        float z=farSide?mix(front,end,.25):mix(front,end,.75);
        deckWeight=gasWeight*deepAlbedo(normalize(frame.bodyClosest+z*frame.bodySlope));
      }
      if(firstInterval||hasCloud||previousCloud||gasGiant){
        float radius=clamp(sqrt(max(0.0,ray.radialSquared+front*front)),groundRadius(),atmosphereRadius);
        vec3 gasDifference=gasWeight-previousGasWeight,deckDifference=deckWeight-previousDeckWeight;
        for(int source=0;source<solarCount;source++){
          if(!any(greaterThan(sunlight[source],vec3(0.0))))continue;
          CumulativeRadiance light=cumulativeScattering(radius,clamp(-front/radius,-1.0,1.0),
            (frame.sunBase[source]+front*frame.sunSlope[source])/radius,-frame.sunSlope[source],hitsGround,phasesM[source],phasesR[source]);
          stellar[source]+=sunlight[source]*(gasDifference*light.gas+deckDifference*light.deck);
        }
      }
      firstInterval=false;
      previousCloud=hasCloud;
      previousGasWeight=gasWeight*clearThrough;
      previousDeckWeight=deckWeight*clearThrough;
      if(hasCloud)for(int source=0;source<solarCount;source++)
        stellar[source]+=result.transmission*cloudLight[source]*weight;
      result.light+=result.transmission*localEmission*weight;
      result.transmission*=through;
      if(all(lessThan(result.transmission,vec3(1e-8)))){
        if(!terminal){
          float radius=clamp(sqrt(max(0.0,ray.radialSquared+end*end)),groundRadius(),atmosphereRadius);
          for(int source=0;source<solarCount;source++){
            if(!any(greaterThan(sunlight[source],vec3(0.0))))continue;
            CumulativeRadiance light=cumulativeScattering(radius,clamp(-end/radius,-1.0,1.0),
              (frame.sunBase[source]+end*frame.sunSlope[source])/radius,-frame.sunSlope[source],hitsGround,phasesM[source],phasesR[source]);
            stellar[source]-=sunlight[source]*(previousGasWeight*light.gas+previousDeckWeight*light.deck);
          }
        }
        result.transmission=vec3(0.0);break;
      }
    }
    result.light=max(vec3(0.0),result.light);
    return result;
  }

`;

// Sample the disk and the full atmospheric chord on separate radial grids
// so texture reconstruction never mixes the foreground with the far limb.
const atmosphereAtlasCoordinates = /* glsl */ `
  uniform vec3 atmosphereAtlasSize;
  const float tangentFraction = ${tangentFraction};
  float diskDistance(float projected) {
    float gap = 1.0-projected;
    return gap >= tangentFraction ? projected/(1.0+tangentFraction)
      : 1.0-2.0*sqrt(max(0.0,gap)*tangentFraction)/(1.0+tangentFraction);
  }
  float projectedRadius(float distanceInDisk) {
    float scaled = distanceInDisk*(1.0+tangentFraction);
    float gap = max(0.0,1.0+tangentFraction-scaled);
    return scaled <= 1.0-tangentFraction ? scaled : min(.999999,1.0-gap*gap/(4.0*tangentFraction));
  }
  const float atmosphereTau = 6.283185307179586;
  uniform mat3 atmosphereAtlasFrame;
`;

const atmosphereAtlasSampling = /* glsl */ `
  #ifdef PLANET_TRANSPORT_ATLAS
    ${atmosphereAtlasCoordinates}
    uniform sampler2D atmosphereLightAtlas;
    uniform sampler2D atmospherePrimaryAtlas;
    uniform sampler2D atmosphereSecondaryAtlas;
    uniform sampler2D atmosphereTransmissionAtlas;
    uniform bool atmosphereAtlasEncoded;

    // The disk and limb use logical texel coordinates. Storage can be larger
    // than the current grid, so wrap the limb at its logical seam rather
    // than at the edge of the backing texture.
    vec4 sampleTransportAtlas(sampler2D atlas, vec2 texel, vec2 storage, bool limb) {
      float width = atmosphereAtlasSize.x;
      if (limb && (texel.x < 0.5 || texel.x > width-0.5)) {
        vec2 last = vec2(width-0.5,texel.y)/storage;
        vec2 first = vec2(0.5,texel.y)/storage;
        return mix(textureLod(atlas,last,0.0),textureLod(atlas,first,0.0),fract(texel.x-0.5));
      }
      return textureLod(atlas,texel/storage,0.0);
    }
  #endif

  AtmosphereSample sampleAtmosphere(ViewRay ray, float back) {
    vec3 stellar[MAX_SOLAR_LIGHTS];
    #ifdef PLANET_TRANSPORT_ATLAS
      float radius = sqrt(max(0.0, ray.radialSquared));
      if (radius >= atmosphereRadius || scatteringShellCount <= 0)
        return AtmosphereSample(vec3(0.0), vec3(1.0));
      vec3 local = transpose(atmosphereAtlasFrame) * ray.closestPoint;
      float inner = minimumLookupRadius();
      float disk = atmosphereAtlasSize.y, limb = atmosphereAtlasSize.z;
      vec2 texel;
      bool throughLimb = radius >= inner;
      if (!throughLimb) {
        vec2 dir = local.xy/max(1.e-12,length(local.xy));
        vec2 p = dir*diskDistance(radius/inner)*(disk-1.0);
        float tile = p.y < 0.0 ? 2.0*disk-1.0 : 0.0;
        texel = vec2(tile+disk-0.5+p.x,0.5+abs(p.y));
      } else {
        float radial = sqrt(clamp((radius - inner) / (atmosphereRadius - inner), 0.0, 1.0));
        texel = vec2(fract(atan(local.y,local.x)/atmosphereTau)*atmosphereAtlasSize.x,disk+0.5+(limb-1.0)*radial);
      }
      vec2 storage = vec2(textureSize(atmosphereLightAtlas, 0));
      vec3 light = decodeRadiance(sampleTransportAtlas(atmosphereLightAtlas, texel, storage, throughLimb).rgb, atmosphereAtlasEncoded);
      vec3 transmission = sampleTransportAtlas(atmosphereTransmissionAtlas, texel, storage, throughLimb).rgb;
      stellar[0] = decodeRadiance(sampleTransportAtlas(atmospherePrimaryAtlas, texel, storage, throughLimb).rgb, atmosphereAtlasEncoded);
      if (solarCount > 1)
        stellar[1] = decodeRadiance(sampleTransportAtlas(atmosphereSecondaryAtlas, texel, storage, throughLimb).rgb, atmosphereAtlasEncoded);
      AtmosphereSample result = AtmosphereSample(light, transmission);
    #else
      AtmosphereSample result = traceAtmosphere(ray, back, stellar);
    #endif
    // The unit radius is the visible pressure level. The opaque lower
    // boundary used to terminate integration lies several scale heights below.
    vec3 p = viewToBody * (ray.closestPoint + sqrt(max(0., 1. - ray.radialSquared)) * ray.towardCamera);
    for (int i = 0; i < solarCount; i++) {
      float visible = eclipseVisibility(p, bodySunDirection[i], i, shadowPixelSize);
      // Approximate diffuse fill beneath the narrow ring bands. A full
      // eclipse still removes the entire contribution of this star.
      result.light += visible * mix(.10, 1., ringTransmission(p, i)) * max(vec3(0.), stellar[i]);
    }
    return result;
  }
`;

export const atmosphereAtlasBakeShader = /* glsl */ `
  #define ATMOSPHERE_ATLAS_BAKE 1
  ${sharedOptics}
  ${mediaOptics}
  ${transportOptics}
  ${atmosphereAtlasCoordinates}
  uniform bool atmosphereAtlasEncoded;
  #ifdef SURV_VOLUME_TRANSPORT
    ${volumeTransportGLSL}
    AtmosphereSample traceVolumeAtlas(ViewRay ray,float back,out vec3 stellar[MAX_SOLAR_LIGHTS]){
      stellar[0]=stellar[1]=vec3(0.0);
      vec3 tr=vec3(1.0),L=vec3(0.0);
      if(ray.radialSquared>=atmosphereRadius*atmosphereRadius)return AtmosphereSample(L,tr);
      float front=sqrt(max(0.0,atmosphereRadius*atmosphereRadius-ray.radialSquared));
      if(perspective)front=min(front,dot(-centerInView/bodyRadius,ray.towardCamera));
      if(front<=back)return AtmosphereSample(L,tr);
      vec3 origin=viewToBody*(ray.closestPoint+front*ray.towardCamera);
      vec3 dir=normalize(-viewToBody*ray.towardCamera);
      float end=front-back,pivot=front,split=clamp(pivot,0.0,end);
      // Keep independent light contributions for the existing eclipse and
      // ring composition. Optical attenuation itself is source independent.
      for(int source=0;source<MAX_SOLAR_LIGHTS;source++){
        if(source>=solarCount&&source>0)break;
        vec3 sun=source<solarCount?normalize(viewToBody*sunDirection[source]):vec3(0.0,0.0,1.0);
        vec3 irradiance=source<solarCount?sunlight[source]*volumePI:vec3(0.0);
        tr=vec3(1.0);L=vec3(0.0);
        viewIntervalFor(origin,dir,0.0,split,pivot,sun,irradiance,false,source,tr,L);
        viewIntervalFor(origin,dir,split,end,pivot,sun,irradiance,false,source,tr,L);
        stellar[source]=L;
      }
      return AtmosphereSample(vec3(0.0),tr);
    }
  #endif
  layout(location = 0) out vec4 lightOut;
  layout(location = 1) out vec4 transmissionOut;
  layout(location = 2) out vec4 primaryOut;
  layout(location = 3) out vec4 secondaryOut;

  void main() {
    float disk = atmosphereAtlasSize.y;
    float row = gl_FragCoord.y - 0.5;
    bool throughLimb = row >= disk;
    float inner = minimumLookupRadius();
    float radius;
    vec2 unit;
    if (throughLimb) {
      float radial = (row-disk)/(atmosphereAtlasSize.z-1.0);
      radius = mix(inner,atmosphereRadius,radial*radial);
      float angle = gl_FragCoord.x*atmosphereTau/atmosphereAtlasSize.x;
      unit = vec2(cos(angle),sin(angle));
    } else {
      float width = 2.0*disk-1.0;
      if (gl_FragCoord.x>=2.0*width) discard;
      bool lower = gl_FragCoord.x>=width;
      vec2 p = vec2(gl_FragCoord.x-(lower?width:0.0)-disk+0.5,lower?-row:row);
      float r = length(p);
      // Keep the entire bilinear footprint, including the last diagonal.
      if (r>disk-1.0+1.415) discard;
      radius = inner*projectedRadius(r/(disk-1.0));
      unit = r>0.0 ? p/r : vec2(1.0,0.0);
    }
    mat3 frame = atmosphereAtlasFrame;
    vec3 radialDirection = frame*vec3(unit,0.0);
    float slope = perspective ? min(0.99999, radius * bodyRadius / length(centerInView)) : 0.0;
    float forward = sqrt(1.0 - slope * slope);
    ViewRay ray = ViewRay(-(forward * frame[2] + slope * radialDirection),
      radius * (forward * radialDirection - slope * frame[2]), radius * radius);
    float back = throughLimb ? -sqrt(max(0.0, atmosphereRadius * atmosphereRadius - ray.radialSquared))
      : sqrt(max(0.0, inner * inner - ray.radialSquared));
    vec3 stellar[MAX_SOLAR_LIGHTS];
    #ifdef SURV_VOLUME_TRANSPORT
      AtmosphereSample transport = traceVolumeAtlas(ray,back,stellar);
    #else
      AtmosphereSample transport = traceAtmosphere(ray, back, stellar);
    #endif
    primaryOut = vec4(encodeRadiance(max(vec3(0.), stellar[0]), atmosphereAtlasEncoded), 0.);
    secondaryOut = vec4(encodeRadiance(max(vec3(0.), stellar[1]), atmosphereAtlasEncoded), 0.);
    lightOut = vec4(encodeRadiance(transport.light, atmosphereAtlasEncoded), 0.0);
    transmissionOut = vec4(transport.transmission, 1.0);
  }
`;

export const virtualTerrainColorShader = /* glsl */ `
    uniform bool terrainPagesReady;
    uniform float terrainBaseFaceSize;
    uniform highp sampler2DArray terrainPageAtlas;
    uniform highp sampler2DArray terrainPageLiquidAtlas;
    uniform bool terrainPagesHaveLiquid;
    uniform sampler2D terrainPageTable;
    float terrainPageSlot(float face,float grid,vec2 page){
      if(any(lessThan(page,vec2(0.0)))||any(greaterThanEqual(page,vec2(grid))))return -1.0;
      float row=2.0*${terrainPageGrid}.0-2.0*grid;
      return floor(textureLod(terrainPageTable,(vec2(page.x,page.y+face*${terrainPageFaceRows}.0+row)+.5)/vec2(${terrainPageGrid}.0,${terrainPageRows}.0),0.0).r*255.0+.5)-1.0;
    }
    struct VirtualTerrainSample {vec4 surface;vec4 liquid;};
    VirtualTerrainSample virtualTerrainSample(vec3 d,vec3 dx,vec3 dy,vec4 fallback,vec4 fallbackLiquid,bool sampleLiquid){
      VirtualTerrainSample result=VirtualTerrainSample(fallback,fallbackLiquid);
      if(!terrainPagesReady)return result;
      vec3 a=abs(d);float face;vec2 numerator;float major;
      if(a.x>=a.y&&a.x>=a.z){face=d.x>=0.0?0.0:1.0;major=a.x;numerator=vec2(d.x>=0.0?-d.z:d.z,-d.y);}
      else if(a.y>=a.z){face=d.y>=0.0?2.0:3.0;major=a.y;numerator=vec2(d.x,d.y>=0.0?d.z:-d.z);}
      else{face=d.z>=0.0?4.0:5.0;major=a.z;numerator=vec2(d.z>=0.0?d.x:-d.x,-d.y);}
      vec2 faceUv=clamp(numerator/major*.5+.5,vec2(0.0),vec2(.999999));
      float footprint=max(length(dx),length(dy))/max(major,1e-6);
      // Blend coarse to fine; unavailable children leave their parents
      // intact. Never replace a finer resident cube by a coarser page.
      for(int level=${terrainPageMinLevel};level<=${terrainPageLevel};level++){
        float grid=exp2(float(level)),resolution=grid*${terrainPageSize}.0;
        if(resolution<terrainBaseFaceSize)continue;
        vec2 coordinate=faceUv*grid,page=floor(coordinate),uv=fract(coordinate);
        float slot=terrainPageSlot(face,grid,page);
        if(slot<0.0)continue;
        vec2 edge=min(uv,1.0-uv)*${terrainPageSize}.0;
        float boundaryWeight=1.0;
        // Same-face neighbours share the exact overlapping texel grid.
        // At missing neighbours, corners and cube seams fade to parent.
        if(edge.x<3.0&&edge.y<3.0)boundaryWeight=smoothstep(.5,3.0,min(edge.x,edge.y));
        else if(edge.x<3.0&&terrainPageSlot(face,grid,page+vec2(uv.x<.5?-1.0:1.0,0.0))<0.0)boundaryWeight=smoothstep(.5,3.0,edge.x);
        else if(edge.y<3.0&&terrainPageSlot(face,grid,page+vec2(0.0,uv.y<.5?-1.0:1.0))<0.0)boundaryWeight=smoothstep(.5,3.0,edge.y);
        float weight=boundaryWeight*(1.0-smoothstep(.75,1.5,footprint*resolution));
        vec2 storageUv=(uv*${terrainPageSize}.0+${terrainPageGutter}.0)/${terrainPageStorageSize}.0;
        vec3 address=vec3(storageUv,slot);
        result.surface=mix(result.surface,textureLod(terrainPageAtlas,address,0.0),weight);
        if(sampleLiquid&&terrainPagesHaveLiquid)
          result.liquid=mix(result.liquid,textureLod(terrainPageLiquidAtlas,address,0.0),weight);
      }
      return result;
    }
    vec3 virtualTerrainColor(vec3 d,vec3 dx,vec3 dy,vec3 fallback){
      return virtualTerrainSample(d,dx,dy,vec4(fallback,0.0),vec4(0.0),false).surface.rgb;
    }
`;

const surfaceMain = /* glsl */ `
  varying vec3 localPoint;
  ${thermalShader}
  uniform samplerCube surfaceTerrain;
  uniform samplerCube liquidMask;
  #ifdef VIRTUAL_TERRAIN_COLOR
    ${virtualTerrainColorShader}
  #endif
  uniform bool hasLiquid;
  uniform vec2 liquidOptics;
  ${liquidReflectionShader}
  ${terrainHorizonLookup}

  const float terrainHeightScale = ${terrainRelief.heightScale};

  vec3 surfaceNormal(vec3 point, float elevation, vec3 normal) {
    vec3 dx = dFdx(point);
    vec3 dy = dFdy(point);
    vec3 u = cross(dy, normal);
    vec3 v = cross(normal, dx);
    float determinant = dot(dx, u);
    // Evaluate derivatives before neighboring fragments can take different branches.
    float elevationDx = dFdx(elevation);
    float elevationDy = dFdy(elevation);
    if (abs(determinant) < 1e-9) return normal;
    vec3 slope = (elevationDx * u + elevationDy * v) / determinant;
    return normalize(normal - slope * terrainHeightScale);
  }

  vec3 surfaceTextureDirection(vec3 direction) {
    // Keep the terrain aligned with its original longitude and latitude axes.
    return vec3(direction.z, -direction.y, direction.x);
  }

  float terrainSunVisibility(vec3 direction, float height, vec3 dx, vec3 dy, int source) {
    vec3 light = bodySunDirection[source];
    vec3 mapDirection = surfaceTextureDirection(direction);
    // The longitude-based tangent frame becomes unstable near the poles.
    // Keep exact tracing there and whenever the horizon map is unavailable.
    if (terrainHorizonReady && abs(mapDirection.y) < .96
      #ifdef VIRTUAL_TERRAIN_COLOR
        && !terrainPagesReady
      #endif
    ) {
      return horizonVisibility(mapDirection, surfaceTextureDirection(light), solarAngularRadius[source]);
    }
    vec3 origin = direction * (1.0 + height * terrainHeightScale);
    float visibility = 1.0;
    // Follow the light ray above the sphere and compare it with nearby terrain.
    for (int step = 0; step < ${terrainRelief.shadowSteps}; ++step) {
      float index = float(step);
      float distance = ${terrainRelief.shadowStart} + ${terrainRelief.shadowStepScale} * index * index;
      vec3 samplePoint = origin + light * distance;
      float sampleRadiusSquared = dot(samplePoint, samplePoint);
      if (sampleRadiusSquared > (1.0 + terrainHeightScale) * (1.0 + terrainHeightScale)) break;
      float sampleRadius = sqrt(sampleRadiusSquared);
      float rayHeight = sampleRadius - 1.0;
      vec3 blockerDirection=surfaceTextureDirection(samplePoint / max(1e-8, sampleRadius));
      vec4 blockerSample=textureGrad(surfaceTerrain,blockerDirection,dx,dy);
      #ifdef VIRTUAL_TERRAIN_COLOR
        blockerSample=virtualTerrainSample(blockerDirection,dx,dy,blockerSample,vec4(0.0),false).surface;
      #endif
      float blocker=blockerSample.a*terrainHeightScale;
      float penumbra = ${terrainRelief.shadowBias} + distance * solarAngularRadius[source];
      visibility = min(visibility, smoothstep(-penumbra, penumbra, rayHeight - blocker + ${terrainRelief.shadowBias}));
      if (visibility <= 0.0) break;
    }
    return visibility;
  }

  void main() {
    ViewRay ray = viewRay();
    #ifdef PLANET_PROXY
      vec3 point = sphereFront(ray, 1.0);
      vec3 direction = normalize(viewToBody * point);
    #else
      #ifdef TERRAIN_PATCH
        vec3 point=transpose(viewToBody)*localPoint;
      #else
        vec3 point = (viewPoint - centerInView) / bodyRadius;
      #endif
      vec3 direction = normalize(localPoint);
    #endif
    vec3 textureDirection = surfaceTextureDirection(direction);
    vec3 dx = dFdx(textureDirection);
    vec3 dy = dFdy(textureDirection);
    #ifdef SURV_VOLUME_GAS_BOUNDARY
      // Catalog radius is a reference pressure surface, not solid terrain.
      // The deep colour map supplies only its unresolved lower-boundary albedo.
      vec4 texel=vec4(0.0);
      vec4 liquidMaterial=vec4(0.0);
    #else
      vec4 texel = textureGrad(surfaceTerrain, textureDirection, dx, dy);
      vec4 liquidMaterial = hasLiquid ? textureGrad(liquidMask, textureDirection, dx, dy) : vec4(0.0);
    #endif
    #ifdef VIRTUAL_TERRAIN_COLOR
      VirtualTerrainSample localSample=virtualTerrainSample(textureDirection,dx,dy,texel,liquidMaterial,hasLiquid);
      texel=localSample.surface;liquidMaterial=localSample.liquid;
    #endif
    vec3 radialNormal = normalize(point);
    vec3 normal = surfaceNormal(point, texel.a, radialNormal);
    #ifdef PLANET_PROXY
      // Derivatives above are evaluated before silhouette discard.
      if (ray.radialSquared >= 1.0) discard;
      writePlanetDepth(point);
    #endif
    #ifdef SURV_VOLUME_GAS_BOUNDARY
      vec3 albedo=deepAlbedo(direction);
    #else
      vec3 albedo = sRGBTransferEOTF(texel).rgb;
    #endif
    // Approximate diffuse stellar sky irradiation, independent of camera mode.
    vec3 illumination = vec3(${referenceSkyIrradiance.toExponential(8)});
    #ifdef SURV_VOLUME_TRANSPORT
      // No legacy clear-sky or cloud irradiance in the experimental path.
      illumination=vec3(0.0);
    #else
      if (atmosphereRadius > 1.0) illumination *= exp(-extinction(scaleHeights));
    #endif
    float surfaceF0 = liquidMaterialF0(liquidMaterial, liquidOptics.x);
    float liquid = liquidMaterial.r;
    float waterRoughness = liquidOptics.y;
    vec3 waterEast = vec3(0.0);
    if (liquid > 0.0) {
      waterRoughness *= liquidRoughness(liquidMaterial.rg);
      waterEast = cross(transpose(viewToBody) * vec3(0.0, 1.0, 0.0), radialNormal);
    }
    vec3 reflected = vec3(0.0);
    float visibilityRadiusSquared = max(1.0, dot(radialNormal, radialNormal));
    float visibilityRadius = sqrt(visibilityRadiusSquared);
    float horizonDip = sqrt(1.0 - 1.0 / visibilityRadiusSquared);
    float radiusSquared = dot(point, point);
    float radius = sqrt(radiusSquared);
    float inverseRadius = 1.0 / max(1e-8, radius);
    float solarRow = solarTableRow(radius);
    // Reflect the local sky as well as the stellar disk. A single outgoing
    // transmittance lookup supplies the optical column along the reflected
    // direction. A homogeneous-source approximation avoids a second
    // atmospheric ray march; the normal view atmosphere is still traced below.
    vec3 skyDirection = vec3(0.0);
    vec3 skyLoss = vec3(0.0);
    vec3 molecularWeight = vec3(0.0);
    vec3 aerosolWeight = vec3(0.0);
    float skyFresnel = 0.0;
    #ifndef SURV_VOLUME_TRANSPORT
    if (liquid > .001 && atmosphereRadius > 1.0) {
      float nv = max(0.0, dot(radialNormal, ray.towardCamera));
      skyFresnel = liquid * liquidFresnel(nv, surfaceF0);
      skyDirection = reflect(-ray.towardCamera, radialNormal);
      #if USE_SOLAR_TRANSMISSION_TABLE == 1
        skyLoss = vec3(1.0) - sunTransmission(radiusSquared, inverseRadius, max(0.0, dot(point, skyDirection)), solarRow);
      #else
        // No extra ray march when the precomputed transmission is unavailable.
        vec3 depth = extinction(scaleHeights);
        skyLoss = vec3(1.0) - exp(-depth / max(.12, nv));
      #endif
      vec3 totalDepth = max(extinction(scaleHeights), vec3(1e-6));
      molecularWeight = molecularCoefficient * scaleHeights.x / totalDepth;
      aerosolWeight = aerosolScattering * scaleHeights.y / totalDepth;
    }
    #endif
    for (int source = 0; source < solarCount; source++) {
      if (!any(greaterThan(sunlight[source], vec3(0.0)))) continue;
      float lit = eclipseVisibility(viewToBody * point, bodySunDirection[source], source, shadowPixelSize);
      if (lit <= 0.) continue;
      #ifdef SURV_VOLUME_SCENE_DIFFUSE
        // First-order sky mean is over the full sphere; at the opaque lower
        // boundary only the upper hemisphere contributes. Isotropic upper
        // hemisphere closure gives E ~= 2*pi*J.
        vec3 skyPoint=normalize(viewToBody*point)*(1.0+min(uTop*.01,2e-6));
        illumination+=lit*sunlight[source]*(2.0*volumePI)*sceneDiffuseMean(skyPoint,source);
      #elif !defined(SURV_VOLUME_TRANSPORT)
        if(atmosphereRadius>1.0)illumination+=lit*sunlight[source]*diffuseIrradiance(clamp(length(point),1.0,atmosphereRadius),dot(radialNormal,sunDirection[source]));
      #endif
      float direct = max(0.0, dot(normal, sunDirection[source]));
      float visibility = lit * sunVisibility(dot(radialNormal, sunDirection[source]), visibilityRadius, horizonDip, source);
      float liquidDirect = liquid > 0.0 ? max(0.0, dot(radialNormal, sunDirection[source])) : 0.0;
      if (max(direct, liquidDirect) <= 0.0 || visibility <= 0.0) continue;
      #ifdef SURV_VOLUME_TRANSPORT
        #ifdef SURV_VOLUME_SCENE_CACHE
          vec3 transmitted=sceneDirectLight(normalize(viewToBody*point)*(1.0+min(uTop*.01,2e-6)),bodySunDirection[source],source);
        #else
          vec3 transmitted=directLightFor(normalize(viewToBody*point)*(1.0+min(uTop*.01,2e-6)),bodySunDirection[source],false);
        #endif
      #else
        vec3 transmitted = atmosphereRadius > 1.0
          ? sunTransmission(radiusSquared, inverseRadius, dot(point, sunDirection[source]), solarRow) : vec3(1.0);
      #endif
      if (skyFresnel > 0.0) {
        float cosine = clamp(dot(skyDirection, sunDirection[source]), -1.0, 1.0);
        float molecularPhase = .1875 * (1.0 + cosine * cosine);
        // Use a softened HG phase for the unresolved sky reflected by
        // surface waves. The direct disk has its own narrow BRDF above.
        vec3 g = .65 * aerosolAsymmetry;
        vec3 g2 = g * g;
        vec3 denominator = max(vec3(.01), 1.0 + g2 - 2.0 * g * cosine);
        vec3 aerosolPhase = .25 * (1.0 - g2) / (denominator * sqrt(denominator));
        vec3 skyRadiance = skyLoss * (molecularWeight * molecularPhase + aerosolWeight * aerosolPhase);
        // A midpoint illumination approximation: sunlight has traversed
        // roughly half the surface optical column before scattering.
        reflected += skyFresnel * visibility * sunlight[source] * sqrt(max(vec3(0.0), transmitted)) * skyRadiance;
      }
      // Neither terrain shadowing nor cloud attenuation can restore light
      // lost in an already opaque solar column.
      if (!any(greaterThan(transmitted, vec3(0.0)))) continue;
      visibility *= ringTransmission(viewToBody * point, source);
      #ifndef SURV_VOLUME_GAS_BOUNDARY
      visibility *= terrainSunVisibility(direction, texel.a, dx, dy, source);
      #endif
      // The reflected sky was accumulated above; a fully blocked direct ray
      // contributes no surface or liquid light regardless of its cloud column.
      if (visibility <= 0.0) continue;
      #if ATMOSPHERE_LAYERS > 0 && ATMOSPHERE_CLOUDS == 1
        transmitted *= exp(-cloudColumn(point, source));
      #endif
      vec3 incident = visibility * sunlight[source] * transmitted;
      if (liquid > 0.0 && liquidDirect > 0.0) {
        vec2 reflection = liquidReflection(radialNormal, ray.towardCamera, sunDirection[source], waterEast,
          surfaceF0, waterRoughness, solarAngularRadius[source]);
        reflected += liquid * reflection.x * incident;
        direct = mix(direct, liquidDirect * reflection.y, liquid);
      } else {
        direct *= 1.0 - liquid;
      }
      illumination += direct * incident;
    }
    vec3 surface = albedo * illumination + reflected + thermalRadiance(textureDirection);
    if (atmosphereRadius > 1.0) {
      AtmosphereSample atmosphere = sampleAtmosphere(ray, sqrt(max(0.0, 1.0 - ray.radialSquared)));
      #ifdef SURV_VOLUME_COLUMN_CLOSURE
        // For a thin atmosphere and non-grazing view, recover the fine
        // column at native screen resolution rather than upsampling a
        // coarse disk atlas. Curved rays still handle the limb.
        if(solarCount==1){
          vec3 viewOut=normalize(viewToBody*ray.towardCamera);
          float cloudRadius=1.0+uSceneMeanCloudHeight;
          vec3 columnPoint=normalize(viewToBody*(ray.closestPoint+sqrt(max(0.0,cloudRadius*cloudRadius-ray.radialSquared))*ray.towardCamera));
          vec3 sun=normalize(bodySunDirection[0]);
          float weight=(1.0-smoothstep(.025,.06,uTop))*smoothstep(.35,.65,dot(columnPoint,viewOut))*smoothstep(.18,.38,dot(columnPoint,sun));
          if(weight>0.0){
            vec3 columnTr,columnLight;
            thinColumnTransport(columnPoint,viewOut,sun,columnTr,columnLight);
            vec3 ground=normalize(viewToBody*point);
            float visible=eclipseVisibility(ground,sun,0,shadowPixelSize)*mix(.10,1.0,ringTransmission(ground,0));
            atmosphere.transmission=mix(atmosphere.transmission,columnTr,weight);
            atmosphere.light=mix(atmosphere.light,columnLight*sunlight[0]*volumePI*visible,weight);
          }
        }
      #endif
      surface = surface * atmosphere.transmission + atmosphere.light;
    }
    gl_FragColor = vec4(safeCapturedRadiance(surface * planetGain * radianceScale), 0.0);
  }
`;

// Standalone consumers retain direct tracing; production samples its Atlas.
export const surfaceShader = `${sharedOptics}${mediaOptics}${transportOptics}${atmosphereAtlasSampling}${surfaceMain}`;
export const surfaceAtlasShader = `${sharedOptics}${mediaOptics}${atmosphereAtlasSampling}
#ifdef SURV_VOLUME_TRANSPORT
${volumeTransportGLSL}
#endif
${surfaceMain}`;

export const gasDeckShader = /* glsl */ `
  ${planetViewRay}
  #ifdef PLANET_DECK_BATCH
    flat varying vec3 scaleHeights;
  #else
    uniform vec3 scaleHeights;
  #endif
  ${gasDeckGeometry}

  void main() {
    ViewRay ray = viewRay();
    if (ray.radialSquared >= opaqueDeckRadius() * opaqueDeckRadius()) discard;
    #ifdef PLANET_PROXY
      // Match the unit-sphere depth convention of the original gas deck.
      writePlanetDepth(sphereFront(ray, 1.0));
    #endif
    gl_FragColor = vec4(0.0);
  }
`;

const atmosphereMain = /* glsl */ `

  void main() {
    ViewRay ray = viewRay();
    float radial = sqrt(ray.radialSquared);
    float edge = max(fwidth(radial), 0.0001);
    if (!gasGiant && radial < 1.0 - 0.75 * edge) {
      // The surface pass already includes this atmosphere. Zero source
      // radiance/opacity is an identity under the shell blend, which never
      // writes depth. Discard before proxy depth reconstruction.
      discard;
    }
    #ifdef PLANET_PROXY
      if (radial >= atmosphereRadius) discard;
      writePlanetDepth(sphereFront(ray, atmosphereRadius));
    #endif

    float deckIntersection = opaqueDeckRadius() * opaqueDeckRadius() - ray.radialSquared;
    float back = gasGiant && deckIntersection > 0.0
      ? sqrt(deckIntersection)
      : -sqrt(max(0.0, atmosphereRadius * atmosphereRadius - ray.radialSquared));
    AtmosphereSample atmosphere = sampleAtmosphere(ray, back);
    vec3 color = atmosphere.light * planetGain * radianceScale;
    float extinctionAlpha = 1.0 - dot(atmosphere.transmission, vec3(0.2126, 0.7152, 0.0722));
    float coverage = gasGiant ? 1.0 : smoothstep(1.0 - 0.75 * edge, 1.0, radial);
    // Add scattered light while attenuating the background only by optical extinction.
    gl_FragColor = vec4(safeCapturedRadiance(color * coverage), extinctionAlpha * coverage);
  }
`;

export const atmosphereShader = `${sharedOptics}${mediaOptics}${transportOptics}${atmosphereAtlasSampling}${atmosphereMain}`;
export const atmosphereCompositeShader = `${sharedOptics}${atmosphereAtlasSampling}${atmosphereMain}`;

// Finite camera-to-object transport. The existing whole-disk/limb
// transport and its atlas are unchanged. Reuse the same cumulative
// columns, Bruneton source integrals and dynamic shell model. Each
// clipped interval evaluates both endpoints (no telescoping assumption).
export const localAtmosphereSegmentShader = `
#define LOCAL_SOLID_TRANSPORT 1
${sharedOptics}${mediaOptics}${transportOpticsCommon}
  AtmosphereSample traceLocalAtmosphere(vec3 endpoint) {
    AtmosphereSample result=AtmosphereSample(vec3(0.0),vec3(1.0));
    if(scatteringShellCount<=0||bodyRadius<=0.0)return result;
    vec3 towardCamera=perspective?normalize(-endpoint):vec3(0.0,0.0,1.0);
    vec3 point=(endpoint-centerInView)/bodyRadius;
    float finish=dot(point,towardCamera);
    vec3 closest=point-finish*towardCamera;
    float b2=dot(closest,closest);
    if(b2>=atmosphereRadius*atmosphereRadius)return result;
    float cameraDepth=finish+(perspective?length(endpoint):-endpoint.z)/bodyRadius;
    float outer=sqrt(max(0.0,atmosphereRadius*atmosphereRadius-b2));
    float start=min(cameraDepth,outer);
    finish=max(finish,-outer);
    float ground=groundRadius();
    bool hitsGround=b2<ground*ground;
    if(hitsGround){
      float groundDepth=sqrt(max(0.0,ground*ground-b2));
      if(start>=groundDepth)finish=max(finish,groundDepth);
      else if(start>-groundDepth)return result; // Camera inside opaque interior is unsupported.
    }
    if(start<=finish)return result;
    ViewRay ray=ViewRay(towardCamera,closest,b2);
    ShellFrame frame;
    frame.bodyClosest=viewToBody*closest;
    frame.bodySlope=viewToBody*towardCamera;
    frame.sunBase=vec2(0.0);frame.sunSlope=vec2(0.0);
    #if ATMOSPHERE_LAYERS > 0 && ATMOSPHERE_AURORAS == 1
      frame.magneticClosest=viewToMagnetic*closest;
      frame.magneticSlope=viewToMagnetic*towardCamera;
    #endif
    float phasesR[MAX_SOLAR_LIGHTS];
    vec3 phasesM[MAX_SOLAR_LIGHTS];
    for(int source=0;source<MAX_SOLAR_LIGHTS;source++){
      phasesR[source]=0.0;phasesM[source]=vec3(0.0);
    }
    for(int source=0;source<solarCount;source++){
      frame.sunBase[source]=dot(closest,sunDirection[source]);
      frame.sunSlope[source]=dot(towardCamera,sunDirection[source]);
      phasesR[source]=rayleighPhase(-frame.sunSlope[source]);
      phasesM[source]=miePhase(-frame.sunSlope[source],aerosolAsymmetry);
    }
    vec4 columnRay=viewColumnRay(b2);
    int count=min(scatteringShellCount,${maxScatteringShells});
    for(int event=0;event<count*2;event++){
      bool farSide=event>=count;
      int shell=farSide?event-count:count-1-event;
      float low=scatteringRadii[shell],high=scatteringRadii[shell+1];
      if(b2>=high*high)continue;
      float a=sqrt(max(0.0,high*high-b2)),b=sqrt(max(0.0,low*low-b2));
      float front=min(start,farSide?-b:a),end=max(finish,farSide?-a:b);
      if(front<=end)continue;
      AtmosphereColumn first=viewColumnAt(columnRay,front),last=viewColumnAt(columnRay,end);
      float signColumn=farSide?-1.0:1.0;
      vec4 integrated=max(vec4(0.0),signColumn*(last.optical-first.optical))*columnRay.w;
      float glow=max(0.0,signColumn*(last.airglow-first.airglow))*columnRay.w*emissionLayer.y;
      vec3 tau=extinction(integrated.rgb*scaleHeights);
      vec3 clearThrough=exp(-tau);
      float cloudDepth;vec3 dynamicLight,cloudLight[MAX_SOLAR_LIGHTS];
      dynamicShell(ray,frame,front,end,cloudDepth,dynamicLight,cloudLight);
      vec3 through=clearThrough*exp(-cloudDepth);
      vec3 weight=sourceWeight(tau+vec3(cloudDepth),through);
      vec3 clearWeight=cloudDepth>0.0?weight/max(sourceWeight(tau,clearThrough),vec3(1e-8)):vec3(1.0);
      vec3 localEmission=dynamicLight+emission*glow;
      #ifdef DIFFUSE_AURORA
      if(glow>0.0&&any(greaterThan(diffuseAurora,vec3(0.0)))){
        vec3 n=frame.bodyClosest+.5*(front+end)*frame.bodySlope;
        float precipitation=smoothstep(-.48,.66,n.x*n.y*3.0+n.z-.35*n.x);
        localEmission+=diffuseAurora*(glow*precipitation);
      }
      #endif
      vec3 local=localEmission*weight;
      bool groundBranch=hitsGround&&!farSide;
      float r0=clamp(sqrt(b2+front*front),ground,atmosphereRadius);
      float r1=clamp(sqrt(b2+end*end),ground,atmosphereRadius);
      vec3 midpoint=viewToBody*(closest+.5*(front+end)*towardCamera);
      for(int source=0;source<solarCount;source++){
        if(!any(greaterThan(sunlight[source],vec3(0.0))))continue;
        // The finite-segment path is selected only for solid planets.
        // Keep one cumulative lookup call site rather than cloning the
        // entire multi-plane sampling kernel at both endpoints.
        vec3 scattered=vec3(0.0);
        int endpoints=min(2,scatteringShellCount+1);
        for(int endpointIndex=0;endpointIndex<endpoints;endpointIndex++){
          bool firstEndpoint=endpointIndex==0;
          float z=firstEndpoint?front:end;
          float r=firstEndpoint?r0:r1;
          CumulativeRadiance cumulative=cumulativeScattering(r,clamp(-z/r,-1.0,1.0),
            (frame.sunBase[source]+z*frame.sunSlope[source])/r,-frame.sunSlope[source],groundBranch,phasesM[source],phasesR[source]);
          if(firstEndpoint)scattered=cumulative.gas;
          else scattered-=clearThrough*cumulative.gas;
        }
        float lit=eclipseVisibility(midpoint,bodySunDirection[source],source,shadowPixelSize);
        lit*=mix(.10,1.,ringTransmission(midpoint,source));
        local+=lit*(sunlight[source]*max(vec3(0.0),scattered)*clearWeight+cloudLight[source]*weight);
      }
      result.light+=result.transmission*local;
      result.transmission*=through;
      if(all(lessThan(result.transmission,vec3(1e-8)))){result.transmission=vec3(0.0);break;}
    }
    result.light=max(vec3(0.0),result.light);
    return result;
  }
`;
