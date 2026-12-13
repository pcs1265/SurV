import { BufferAttribute, BufferGeometry, Color, CustomBlending, IcosahedronGeometry, Mesh,
  OneFactor, OneMinusSrcAlphaFactor, Points, Scene, ShaderMaterial, SrcAlphaFactor, Vector3,
  ZeroFactor, type Camera, type WebGLRenderer } from 'three';
import type { MinorBody, MinorScene } from './minor-bodies';
import type { SceneLight } from './space-scene';
import { earthRadiusKm } from './stellar-system';
import { fractalNoise, TAU } from './spherical-noise';
import { referenceSkyIrradiance } from './radiance-policy';
import { mapColors } from './ui-colors';

function nucleus(body: MinorBody, radianceScale: { value: number }, planetGain: { value: number }) {
  const geometry = new IcosahedronGeometry(1, 36);
  const p = geometry.getAttribute('position');
  const comet = body.kind === 'comet';
  const shades = new Float32Array(p.count);
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const relief = fractalNoise(x, y, z, body.seed, 2);
    const neck = comet ? 1 - .32 * Math.exp(-14 * (x + .18) ** 2) : 1;
    const r = .69 + .31 * relief;
    p.setXYZ(i, x * r, y * r * neck * (comet ? .55 : .78), z * r * neck * .74);
    shades[i] = .45 + fractalNoise(x, y, z, body.seed + 1, 6);
  }
  geometry.computeVertexNormals();
  geometry.setAttribute('shade', new BufferAttribute(shades, 1));
  const material = new ShaderMaterial({
    uniforms: {
      radianceScale, planetGain,
      albedo: { value: new Color(comet ? 0x504d4c : body.seed % 2 ? 0x998574 : 0x77787b) },
      directions: { value: [new Vector3(), new Vector3()] },
      flux: { value: [new Vector3(), new Vector3()] },
    },
    vertexShader: /* glsl */ `
      attribute float shade;
      varying float rockShade;
      varying vec3 n, local;
      void main() {
        rockShade = shade;
        local = position;
        n = normalMatrix * normal;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
      }`,
    fragmentShader: /* glsl */ `
      uniform float radianceScale, planetGain;
      uniform vec3 albedo, directions[2], flux[2];
      varying float rockShade;
      varying vec3 n, local;
      void main() {
        vec3 light = vec3(${referenceSkyIrradiance.toExponential(8)});
        for (int i=0; i<2; i++) light += flux[i] * max(0., dot(normalize(n), directions[i]));
        vec3 grain = fract(local * 841. + .13);
        grain += dot(grain, grain.yzx + 19.19);
        float dust = .83 + .34 * fract((grain.x + grain.y) * grain.z);
        gl_FragColor = vec4(min(vec3(65000.), light * albedo * rockShade * dust * planetGain * radianceScale), 0.);
      }`,
  });
  const mesh = new Mesh(geometry, material);
  mesh.scale.setScalar(body.radiusKm / earthRadiusKm);
  return mesh;
}

export function createMinorLayer(scene: Scene, radianceScale: { value: number }, planetGain: { value: number }) {
  const guide = new Scene();
  let model: MinorScene | undefined;
  let rocks: ReturnType<typeof nucleus>[] = [];
  const geometry = new BufferGeometry();
  const material = new ShaderMaterial({
    transparent: true, depthWrite: false, depthTest: false, toneMapped: false,
    blending: CustomBlending, blendSrc: SrcAlphaFactor, blendDst: OneMinusSrcAlphaFactor,
    blendSrcAlpha: ZeroFactor, blendDstAlpha: OneFactor,
    uniforms: { color: { value: new Color(mapColors.orbit) }, opacity: { value: 1 }, ratio: { value: 1 } },
    vertexShader: /* glsl */ `
      uniform float ratio;
      attribute vec2 style;
      varying float alpha;
      void main(){
        alpha = style.y;
        gl_PointSize = ratio * style.x;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 color;
      uniform float opacity;
      varying float alpha;
      void main(){
        float edge = 1. - smoothstep(.1, .5, length(gl_PointCoord - .5));
        gl_FragColor = vec4(color, opacity * alpha * edge);
        #include <colorspace_fragment>
      }`,
  });
  const points = new Points(geometry, material);
  points.frustumCulled = false;
  guide.add(points);
  const tailCount = 80;
  const delta = new Vector3();
  let lastHours = NaN;
  function release() {
    geometry.dispose();
    material.dispose();
    for (const rock of rocks) {
      rock.geometry.dispose();
      rock.material.dispose();
    }
  }
  function clear() {
    release();
    for (const rock of rocks) scene.remove(rock);
    rocks = [];
    model = undefined;
  }
  return {
    release, clear,
    set(next?: MinorScene) {
      clear();
      model = next;
      lastHours = NaN;
      if (!next) return;
      rocks = next.targets.map(body => nucleus(body, radianceScale, planetGain));
      scene.add(...rocks);
      const count = next.belt.length + tailCount;
      geometry.setAttribute('position', new BufferAttribute(new Float32Array(count * 3), 3));
      const style = new BufferAttribute(new Float32Array(count * 2), 2);
      for (let i = 0; i < next.belt.length; i++) {
        const size = (i * .618034) % 1;
        style.setXY(i, 1.4 + size ** 3 * 2, .37 + .53 * size);
      }
      geometry.setAttribute('style', style);
    },
    update(camera: Camera, hours: number, lights: readonly SceneLight[], height: number) {
      if (!model) return;
      for (const [index, body] of model.targets.entries()) {
        const rock = rocks[index];
        rock.position.set(...body.positionAt(hours));
        const depth = Math.abs(delta.copy(rock.position).applyMatrix4(camera.matrixWorldInverse).z);
        const projection = camera.projectionMatrix.elements;
        const diameter = rock.scale.x * height * projection[5] / (projection[15] === 0 ? depth : 1);
        rock.visible = diameter >= .5;
        if (!rock.visible) continue;
        rock.rotation.set(.37, TAU * (hours % body.periodHours) / body.periodHours, .24);
        const { directions, flux } = rock.material.uniforms;
        for (const [i, light] of lights.entries()) {
          const direction = directions.value[i].set(...light.position).sub(rock.position);
          flux.value[i].set(...light.color).multiplyScalar(light.irradiance / direction.lengthSq());
          direction.transformDirection(camera.matrixWorldInverse);
        }
      }
    },
    draw(renderer: WebGLRenderer, camera: Camera, hours: number, opacity: number) {
      if (!model || !opacity) return;
      if (hours !== lastHours) {
        lastHours = hours;
        const { belt, targets, axis } = model;
        const center = model.centerAt(hours);
        points.position.set(...center);
        const positions = geometry.getAttribute('position'), style = geometry.getAttribute('style');
        for (let i = 0; i < belt.length; i++) {
          const { basis: [a, b], period } = belt[i];
          const angle = TAU * (hours % period) / period;
          const c = Math.cos(angle), s = Math.sin(angle);
          positions.setXYZ(i, a[0]*c+b[0]*s, a[1]*c+b[1]*s, a[2]*c+b[2]*s);
        }
        // A schematic anti-stellar plume, most active near periapsis.
        const comet = targets.find(body => body.kind === 'comet')!;
        delta.set(...comet.positionAt(hours)).sub(points.position);
        const distance = delta.length();
        const activity = Math.min(1, (axis / distance) ** 2);
        for (let i = 0; i < tailCount; i++) {
          const t = i / tailCount;
          const f = 1 + .68 * activity * axis * t / distance;
          positions.setXYZ(belt.length+i, delta.x*f, delta.y*f, delta.z*f);
          style.setXY(belt.length+i, 6 + t * 16, activity * .54 * (1-t) ** 2);
        }
        positions.needsUpdate = style.needsUpdate = true;
      }
      material.uniforms.opacity.value = opacity;
      material.uniforms.ratio.value = renderer.getPixelRatio();
      renderer.render(guide, camera);
    },
  };
}
