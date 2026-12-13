import {
  CustomBlending, DoubleSide, Mesh, OneFactor, OneMinusSrcAlphaFactor, RingGeometry,
  ShaderMaterial, ZeroFactor, type IUniform,
} from 'three';
import type { ScenePlanet } from './space-scene';

export function createPlanetRing(ring: NonNullable<ScenePlanet['ring']>, optics: Record<string, IUniform>) {
  const geometry = new RingGeometry(ring.inner, ring.outer, 256).rotateX(-Math.PI / 2);
  const material = new ShaderMaterial({
    uniforms: {
      ...optics, innerRadius: { value: ring.inner }, outerRadius: { value: ring.outer },
      opticalDepth: { value: ring.opticalDepth },
    },
    side: DoubleSide, transparent: true, depthWrite: false,
    blending: CustomBlending, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor,
    blendSrcAlpha: ZeroFactor, blendDstAlpha: OneMinusSrcAlphaFactor,
    vertexShader: /* glsl */ `
      varying vec3 localPoint, viewPoint;
      void main() {
        localPoint = position;
        vec4 p = modelViewMatrix * vec4(position, 1.);
        viewPoint = p.xyz;
        gl_Position = projectionMatrix * p;
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 localPoint, viewPoint;
      uniform mat3 viewToBody;
      uniform bool perspective;
      uniform vec3 sunDirection[2], sunlight[2];
      uniform int solarCount;
      uniform float radianceScale, planetGain, innerRadius, outerRadius, opticalDepth;
      float band(float x, float frequency) {
        return cos(x * frequency) * (1. - smoothstep(.6, 3., fwidth(x) * frequency));
      }
      void main() {
        float x = (length(localPoint) - innerRadius) / (outerRadius - innerRadius);
        float edge = max(.003, fwidth(x));
        float density = .65 + .16 * band(x, 42.) + .12 * band(x, 128.) + .09 * band(x, 383.)
          + .08 * band(x, 913.);
        density *= smoothstep(0., .21, x) * (1. - smoothstep(.92, 1., x));
        density *= smoothstep(.021 - edge, .021 + edge, abs(x - .667))
          * (.12 + .88 * smoothstep(.006 - edge, .006 + edge, abs(x - .86)));
        vec3 eye = viewToBody * (perspective ? normalize(-viewPoint) : vec3(0.,0.,1.));
        float alpha = 1. - exp(-opticalDepth * density / max(.005, abs(eye.y)));
        vec3 light = vec3(0.);
        for (int i = 0; i < solarCount; i++) {
          vec3 sun = viewToBody * sunDirection[i];
          float impact = length(localPoint + sun * max(0., -dot(localPoint, sun)));
          float shadow = smoothstep(.99, 1.01, impact);
          float transmission = sun.y * eye.y < 0. ? exp(-density * opticalDepth) : 1.;
          light += sunlight[i] * shadow * transmission * abs(sun.y);
        }
        vec3 albedo = mix(vec3(.42,.32,.23), vec3(.90,.85,.74), density);
        gl_FragColor = vec4(min(vec3(65000.), light * albedo * alpha * planetGain * radianceScale), alpha);
      }`,
  });
  material.forceSinglePass = true;
  const mesh = new Mesh(geometry, material);
  mesh.renderOrder = 1;
  return {
    mesh, outer: ring.outer,
    dispose() {
      mesh.removeFromParent();
      geometry.dispose();
      material.dispose();
    },
  };
}
