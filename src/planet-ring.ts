import { eclipseShader } from './eclipse';
import {
  BackSide, BoxGeometry, CustomBlending, DataArrayTexture, DataTexture, RedFormat, LinearFilter, LinearMipmapLinearFilter,
  Mesh, OneFactor, OneMinusSrcAlphaFactor, ShaderMaterial, Vector3, ZeroFactor, type IUniform,
} from 'three';
import { ringProfile, ringResolution, ringTransmissions, transmissionLayers } from './ring-profile';
import type { ScenePlanet } from './space-scene';

export function createPlanetRing(ring: NonNullable<ScenePlanet['ring']>, optics: Record<string, IUniform>) {
  const strip = ringProfile(ring.seed, ring.opticalDepth);
  const profile = new DataTexture(strip, ringResolution, 1);
  const transmission = new DataArrayTexture(ringTransmissions(strip), ringResolution, 1, transmissionLayers);
  transmission.format = RedFormat;
  transmission.generateMipmaps = true;
  transmission.magFilter = LinearFilter;
  transmission.minFilter = LinearMipmapLinearFilter;
  transmission.needsUpdate = true;
  profile.generateMipmaps = true;
  profile.magFilter = LinearFilter;
  profile.minFilter = LinearMipmapLinearFilter;
  profile.needsUpdate = true;
  const bounds = new Vector3(ring.inner, ring.outer, ring.thickness);
  const pixelSize = { value: .001 };
  // The back faces supply one ray per pixel even if the camera enters the slab.
  const geometry = new BoxGeometry(2 * ring.outer, 1, 2 * ring.outer);
  const createMaterial = (behind: boolean) => new ShaderMaterial({
    uniforms: {
      ...optics, behind: { value: behind }, ringProfileMap: { value: profile }, ringBounds: { value: bounds }, pixelSize,
    },
    side: BackSide, transparent: true, depthWrite: false,
    blending: CustomBlending, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor,
    blendSrcAlpha: ZeroFactor, blendDstAlpha: OneMinusSrcAlphaFactor,
    vertexShader: /* glsl */ `
      uniform vec3 ringBounds;
      uniform float pixelSize;
      varying vec3 localPoint, viewPoint;
      void main() {
        localPoint = position;
        localPoint.y *= max(ringBounds.z, pixelSize);
        vec4 p = modelViewMatrix * vec4(localPoint, 1.);
        viewPoint = p.xyz;
        gl_Position = projectionMatrix * p;
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 localPoint, viewPoint;
      uniform mat3 viewToBody;
      uniform mat4 projectionMatrix;
      uniform bool perspective, behind;
      uniform vec3 sunDirection[2], sunlight[2], ringBounds;
      uniform float bodyRadius, pixelSize, atmosphereRadius;
      uniform int solarCount;
      ${eclipseShader}
      uniform float radianceScale, planetGain;
      uniform sampler2D ringProfileMap;

      float phase(float g, float c) {
        float d = 1. + g * g - 2. * g * c;
        return (1. - g * g) / (d * sqrt(d));
      }

      // Mean exp(-tau) over a segment whose endpoints have optical paths a,b.
      float attenuation(float a, float b) {
        float d = abs(b - a);
        return exp(-min(a,b)) * (d < .001 ? 1. - .5*d : (1. - exp(-d)) / d);
      }

      // Resolve small clumps only when their projected scale exceeds a pixel.
      // Cartesian coordinates keep the texture continuous across the meridian.
      float grainNoise(vec2 p) {
        vec3 q = fract(p.xyx * vec3(.1031,.1030,.0973));
        q += dot(q,q.yzx + 33.33);
        return fract((q.x+q.y)*q.z);
      }
      float clumps(vec2 p) {
        vec2 a = floor(p), w = smoothstep(vec2(0.),vec2(1.),fract(p));
        return mix(mix(grainNoise(a), grainNoise(a+vec2(1.,0.)), w.x),
          mix(grainNoise(a+vec2(0.,1.)),grainNoise(a+1.),w.x),w.y);
      }
      void main() {
        vec3 viewEye = perspective ? normalize(-viewPoint) : vec3(0.,0.,1.);
        vec3 eye = viewToBody * viewEye;
        // Widen unresolved vertical extent only at grazing incidence.
        float height = max(ringBounds.z, pixelSize * (1. - smoothstep(.0,.12,abs(eye.y))));
        float halfHeight = .5 * height;
        float inner = ringBounds.x, outer = ringBounds.y;
        float radialSpeed2 = max(1.e-9, dot(eye.xz, eye.xz));
        float along = dot(localPoint.xz, eye.xz);
        float delta = along*along + radialSpeed2 * (outer*outer - dot(localPoint.xz,localPoint.xz));
        if (delta <= 0.) discard;
        float start = max(0., (-along - sqrt(delta)) / radialSpeed2);
        float end = (-along + sqrt(delta)) / radialSpeed2;
        if (abs(eye.y) > 1.e-7) {
          vec2 slab = (vec2(-halfHeight,halfHeight) - localPoint.y) / eye.y;
          start = max(start, min(slab.x, slab.y));
          end = min(end, max(slab.x, slab.y));
        } else if (abs(localPoint.y) > halfHeight) discard;
        if (perspective) end = min(end, length(viewPoint) / bodyRadius);
        // Distances increase toward the eye. Split chords crossing the
        // atmosphere at closest approach, inside the empty ring hole.
        // The shell then attenuates only the far arc, even for edge-on rays.
        float middle = -dot(localPoint, eye);
        vec3 closest = localPoint + middle * eye;
        float impact2 = dot(closest, closest);
        if (impact2 < atmosphereRadius * atmosphereRadius) {
          if (behind) end = min(end, middle);
          else start = max(start, middle);
        } else if (behind) discard;
        if (end <= start) discard;
        vec3 front = localPoint + eye * end;
        float span = end - start;
        vec4 clip = projectionMatrix * vec4(viewPoint + viewEye * (bodyRadius * end), 1.);
        gl_FragDepth = clamp(.5 + .5 * clip.z / max(clip.w, 1.e-7), 0., 1.);

        float width = outer - inner;
        float slope = sqrt(radialSpeed2);
        float mu = abs(eye.y);
        float radialSlope = dot(normalize(front.xz + vec2(1.e-8)), eye.xz);
        float scale = perspective ? length(viewPoint) / max(.001, length(viewPoint - bodyRadius * (transpose(viewToBody) * localPoint))) : 1.;
        float footprint = min(.2 * width, pixelSize * scale * sqrt(1. + radialSlope*radialSlope / max(.000004, mu*mu)));
        int count = int(clamp(ceil(span * slope / max(pixelSize, width / 2048.)), 1., 32.));
        float ds = span / float(count);
        // For a thin chord, integrate parallel subpixel rays independently.
        // Filtering optical depth before exponentiation would fill narrow gaps.
        int taps = count == 1 && footprint * float(${ringResolution}) > width ? 4 : 1;
        float lod = log2(max(1., max(ds * slope, footprint * 1.25 / float(taps)) * float(${ringResolution}) / width));
        float through = 1., accumulatedOpacity = 0.;
        vec3 radiance = vec3(0.);
        for (int j = 0; j < 32; j++) {
          if (j >= count * taps || through < .0001) break;
          vec3 p = front - eye * ((float(j / taps) + .5) * ds);
          float offset = (float(j % taps) + .5) / float(taps) - .5;
          float radius = length(p.xz) + offset * footprint;
          if (radius < inner || radius > outer) continue;
          float x = (radius - inner) / width;
          vec3 grain = textureLod(ringProfileMap, vec2(x,.5), lod).rgb;
          float tau = 3. * grain.r;
          if (tau <= 0.) continue;
          float detail = 1. - smoothstep(.002, .011, footprint);
          if (detail > 0.) {
            float noise = clumps(p.xz * 105.) - .5;
            noise += (clumps(p.xz * 315.) - .5) * (1. - smoothstep(.001, .003, footprint));
            tau *= 1. + .54 * detail * noise;
            grain.g = clamp(grain.g + .22 * detail * noise, 0., 1.);
          }
          float path = tau * ds / height;
          float opacity = 1. - exp(-path);
          vec3 albedo = mix(vec3(.29,.155,.078), vec3(.88,.93,1.), grain.g);
          vec3 source = vec3(0.);
          for (int i = 0; i < solarCount; i++) {
            vec3 sun = viewToBody * sunDirection[i];
            float cosine = clamp(-dot(sun,eye), -1., 1.);
            float mu0 = max(.0001, abs(sun.y));
            vec3 toStar = sun - p * eclipseStar[i].x;
            float invDistance = inversesqrt(dot(toStar,toStar));
            vec3 ray = toStar * invDistance;
            float depth = max(0., -dot(p,ray));
            vec3 impact = p + ray * depth;
            float lit = eclipseVisibility(p, sun, i, pixelSize)
              * filteredDisk(dot(impact,impact), 1., depth * eclipseStar[i].y * invDistance, pixelSize);
            // Optical paths from the sun-facing boundary to both ends of this sample.
            float y = .5 - sign(sun.y) * p.y / height;
            float dy = .5 * sign(sun.y) * eye.y * ds / height;
            float a = tau * clamp(y-dy,0.,1.) / mu0;
            float b = tau * clamp(y+dy,0.,1.) / mu0;
            float scatter = path * attenuation(a, b + path);
            float forward = .07 + .29 * grain.b;
            float angular = mix(.54 + .46 * phase(-.43,cosine), phase(.84,cosine), forward);
            float backlit = sun.y * eye.y < 0. ? exp(-.9*tau) : 1.;
            vec3 diffuse = .24 * albedo * opacity * mu0 * backlit * (1. - exp(-tau));
            // Light reflected by the extended globe fills the unlit face.
            float planetPhase = clamp(dot(normalize(p),sun), -1., 1.);
            float bounce = .045 * opacity * (1. + planetPhase) / (radius * radius);
            source += sunlight[i] * (lit * (.25 * angular * scatter + diffuse) + bounce);
          }
          radiance += through * albedo * source / float(taps);
          accumulatedOpacity += through * opacity / float(taps);
          if (taps == 1) through *= 1. - opacity;
        }
        if (accumulatedOpacity <= 0.) discard;
        float coverage = min(1., (ringBounds.z + mu * width) / pixelSize);
        vec3 captured = radiance * (coverage * planetGain * radianceScale);
        gl_FragColor = vec4(min(vec3(16000.), captured), accumulatedOpacity * coverage);
      }`,
  });
  // Both passes share all live optical uniforms and textures. The opaque
  // surface/deck already writes depth before either transparent pass.
  const material = createMaterial(false);
  const mesh = new Mesh(geometry, material);
  const farArc = new Mesh(geometry, createMaterial(true));
  farArc.renderOrder = -1;
  mesh.add(farArc);
  mesh.renderOrder = 1;
  return {
    mesh, outer: ring.outer, bounds, profile, transmission,
    prepare(screenRadius: number) {
      pixelSize.value = 1 / Math.max(1, screenRadius);
      mesh.visible = screenRadius * ring.outer >= .5;
    },
    dispose() {
      mesh.removeFromParent();
      profile.dispose();
      transmission.dispose();
      geometry.dispose();
      farArc.material.dispose();
      material.dispose();
    },
  };
}
