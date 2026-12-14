import { BufferAttribute, BufferGeometry, Color, CustomBlending, IcosahedronGeometry, Mesh,
  OneFactor, OneMinusSrcAlphaFactor, Points, Quaternion, Scene, ShaderMaterial, SrcAlphaFactor, Vector3,
  ZeroFactor, Sphere, type Camera, type Frustum, type WebGLRenderer } from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { createMinorShadow, diskSamples, minorShadowShader } from './minor-shadow';
import { surfaceTable } from './minor-occlusion';
import { minorTerrain } from './minor-terrain';
import type { MinorBody, MinorScene } from './minor-bodies';
import { writeBeltPosition } from './asteroid-population';
import type { SceneLight } from './space-scene';
import { earthRadiusKm } from './stellar-system';
import { TAU } from './spherical-noise';
import { referenceSkyIrradiance } from './radiance-policy';
import { mapColors } from './ui-colors';

// Split each edge once, sharing its midpoint across adjacent triangles.
// Six subdivisions give 40,962 vertices and fit a 16-bit index buffer.
function unitSphere() {
  const base = new IcosahedronGeometry(1, 0);
  base.deleteAttribute('uv');
  base.deleteAttribute('normal');
  const mesh = mergeVertices(base);
  const points = Array.from(mesh.getAttribute('position').array);
  let faces = Array.from(mesh.index!.array);
  for (let level = 0; level < 6; level++) {
    const edges = new Map<number, number>();
    function midpoint(a: number, b: number) {
      const key = Math.min(a, b) * 65536 + Math.max(a, b);
      const cached = edges.get(key);
      if (cached !== undefined) return cached;
      const x = points[3*a] + points[3*b];
      const y = points[3*a+1] + points[3*b+1];
      const z = points[3*a+2] + points[3*b+2];
      const r = Math.hypot(x, y, z);
      const index = points.length / 3;
      points.push(x/r, y/r, z/r);
      edges.set(key, index);
      return index;
    }
    const next: number[] = [];
    for (let i = 0; i < faces.length; i += 3) {
      const a = faces[i], b = faces[i+1], c = faces[i+2];
      const ab = midpoint(a, b), bc = midpoint(b, c), ca = midpoint(c, a);
      next.push(a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca);
    }
    faces = next;
  }
  mesh.setAttribute('position', new BufferAttribute(new Float32Array(points), 3));
  // Interleave the four children of each parent across shadow bands.
  const order = new Uint16Array(faces.length);
  for (let face = 0; face < faces.length / 3; face++) {
    const target = (face % 4) * (faces.length / 4) + 3 * Math.floor(face / 4);
    for (let v = 0; v < 3; v++) order[target+v] = faces[3*face+v];
  }
  mesh.setIndex(new BufferAttribute(order, 1));
  return mesh;
}

let sphere: BufferGeometry | undefined;
function nucleusGeometry(body: MinorBody) {
  sphere ??= unitSphere();
  const geometry = sphere.clone();
  const terrain = minorTerrain(body);
  const p = geometry.getAttribute('position');
  const textures = new Float32Array(p.count);
  const shades = new Float32Array(p.count);
  let extent = 0;
  for (let i = 0; i < p.count; i++) {
    const { x, y, z, shade, texture } = terrain(p.getX(i), p.getY(i), p.getZ(i));
    extent = Math.max(extent, Math.hypot(x, y, z));
    p.setXYZ(i, x, y, z);
    shades[i] = shade;
    textures[i] = texture;
  }
  geometry.scale(1 / extent, 1 / extent, 1 / extent);
  geometry.computeVertexNormals();
  geometry.setAttribute('textureStrength', new BufferAttribute(textures, 1));
  geometry.setAttribute('shade', new BufferAttribute(shades, 1));
  return geometry;
}

export const minorSurfaceShaders = {
  vertexShader: /* glsl */ `
    flat out int surface;
    attribute float shade, textureStrength;
    varying float rockShade, strength;
    varying vec3 n, local;
    void main() {
      surface = gl_VertexID / 3;
      rockShade = shade;
      strength = textureStrength;
      local = position;
      n = normal;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
    }`,
  fragmentShader: /* glsl */ `
    uniform float radianceScale, planetGain;
    uniform vec3 albedo, flux[2];
    varying float rockShade, strength;
    varying vec3 n, local;
    ${minorShadowShader}
    float hashRock(vec3 p) {
      p = fract(p * .1031);
      p += dot(p, p.yzx + 33.33);
      return fract((p.x + p.y) * p.z);
    }
    // Value noise and its analytic gradient. Differencing adjacent
    // fragments here would make close-up relief break into 2x2 blocks.
    vec4 stone(vec3 p) {
      vec3 i = floor(p), f = fract(p);
      vec3 t = f*f*(3. - 2.*f);
      vec3 a = vec3(1.,0.,0.);
      vec4 lo = vec4(hashRock(i), hashRock(i+a.yxy), hashRock(i+a.yyx), hashRock(i+a.yxx));
      vec4 hi = vec4(hashRock(i+a), hashRock(i+a.xxy), hashRock(i+a.xyx), hashRock(i+1.));
      vec4 x = mix(lo, hi, t.x);
      vec2 xy = mix(x.xz, x.yw, t.y);
      vec4 delta = hi - lo;
      vec3 gradient = vec3(
        mix(mix(delta.x, delta.y, t.y), mix(delta.z, delta.w, t.y), t.z),
        mix(x.y - x.x, x.w - x.z, t.z), xy.y - xy.x
      );
      return vec4(gradient * 6. * f * (1. - f), mix(xy.x, xy.y, t.z) - .5);
    }
    void main() {
      vec3 N = normalize(n);
      float footprint = max(length(dFdx(local)), length(dFdy(local)));
      vec4 detail = vec4(0.);
      float scale = 29.;
      for (int k=0; k<5; k++) {
        float weight = 1. - smoothstep(.35, 1.25, footprint * scale);
        if (weight <= 0.) break;
        detail += weight * stone(local * scale);
        scale *= 2.17;
      }
      float dust = 1. + strength * .19 * detail.w;
      vec3 slope = detail.xyz - N * dot(N, detail.xyz);
      vec3 face = normalize(cross(dFdx(local), dFdy(local)));
      vec3 micro = normalize(N - .26 * strength * slope);
      vec3 light = vec3(${referenceSkyIrradiance.toExponential(8)});
      light += flux[0] * directLight(rangesA, edgesA, 0, countA, face, micro);
      light += flux[1] * directLight(rangesB, edgesB, ${diskSamples}, countB, face, micro);
      gl_FragColor = vec4(min(vec3(65000.), light * albedo * rockShade * dust * planetGain * radianceScale), 0.);
    }`,
};

function nucleus(body: MinorBody, radianceScale: { value: number }, planetGain: { value: number }) {
  const comet = body.kind === 'comet';
  const geometry = nucleusGeometry(body);
  const receivers = surfaceTable(geometry);
  const shadows = [createMinorShadow(receivers), createMinorShadow(receivers)];
  const [a, b] = shadows;
  const material = new ShaderMaterial({
    uniforms: {
      radianceScale, planetGain,
      albedo: { value: new Color(comet ? 0x504d4c : body.seed % 2 ? 0x8e8175 : 0x707174) },
      planes: { value: receivers.texture },
      edgesA: a.edges, edgesB: b.edges,
      diskA: a.disk, diskB: b.disk,
      rangesA: a.ranges, rangesB: b.ranges, countA: a.count, countB: b.count,
      rays: { value: [...a.rays, ...b.rays] },
      flux: { value: [new Vector3(), new Vector3()] },
    },
    ...minorSurfaceShaders,
  });
  const mesh = new Mesh(geometry.toNonIndexed(), material);
  geometry.dispose();
  mesh.scale.setScalar(body.radiusKm / earthRadiusKm);
  return Object.assign(mesh, { shadows, receivers });
}

export function createMinorLayer(scene: Scene, radianceScale: { value: number }, planetGain: { value: number }) {
  const guide = new Scene();
  let model: MinorScene | undefined;
  let rocks: (ReturnType<typeof nucleus> | undefined)[] = [];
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
  // At most two host-local batches, sharing one shader. Keeping the primary
  // translation in the model matrix avoids loss of local Float32 precision.
  const batches = Array.from({ length: 2 }, () => {
    const geometry = new BufferGeometry();
    const points = new Points(geometry, material);
    points.frustumCulled = false;
    guide.add(points);
    return { geometry, points };
  });
  batches[1].points.visible = false;
  const tailCount = 80;
  const delta = new Vector3();
  const inverse = new Quaternion();
  const bounds = new Sphere();
  let lastHours = NaN;
  function releaseRock(rock: ReturnType<typeof nucleus>) {
    for (const shadow of rock.shadows) shadow.dispose();
    rock.receivers.texture.dispose();
    rock.geometry.dispose();
    rock.material.dispose();
  }
  function release() {
    for (const batch of batches) batch.geometry.dispose();
    material.dispose();
    for (const rock of rocks) {
      if (!rock) continue;
      releaseRock(rock);
    }
  }
  function clear() {
    release();
    for (const rock of rocks) if (rock) scene.remove(rock);
    rocks = [];
    for (const batch of batches) {
      batch.points.visible = false;
      batch.geometry.deleteAttribute('position');
      batch.geometry.deleteAttribute('style');
    }
    model = undefined;
  }
  return {
    release, clear,
    prepareGuide: (renderer: WebGLRenderer, camera: Camera) => {
      // compileAsync traverses visible objects; use one temporary visible batch
      // when no system has been installed, without allocating a point buffer.
      const points = batches[0].points;
      const visible = points.visible;
      points.visible = true;
      const result = renderer.compileAsync(guide, camera);
      points.visible = visible;
      return result;
    },
    set(next?: MinorScene) {
      clear();
      model = next;
      lastHours = NaN;
      if (!next) return;

      for (let index = 0; index < next.groups.length; index++) {
        const group = next.groups[index];
        const { geometry, points } = batches[index];
        const count = group.belt.length + (group.comet ? tailCount : 0);
        geometry.setAttribute('position', new BufferAttribute(new Float32Array(count * 3), 3));
        const style = new BufferAttribute(new Float32Array(count * 2), 2);
        for (let i = 0; i < group.belt.length; i++) {
          const size = (i * .618034) % 1;
          style.setXY(i, 1.4 + size ** 3 * 2, .37 + .53 * size);
        }
        geometry.setAttribute('style', style);
        points.visible = true;
      }
    },
    update(camera: Camera, hours: number, lights: readonly SceneLight[], height: number,
      renderer: WebGLRenderer, frustum?: Frustum) {
      if (!model) return;
      for (const [index, body] of model.targets.entries()) {
        const position = body.positionAt(hours);
        const depth = Math.abs(delta.set(...position).applyMatrix4(camera.matrixWorldInverse).z);
        const projection = camera.projectionMatrix.elements;
        const diameter = body.radiusKm / earthRadiusKm * height * projection[5] / (projection[15] === 0 ? depth : 1);
        let rock = rocks[index];
        bounds.center.set(...position);
        bounds.radius = body.radiusKm / earthRadiusKm;
        if (diameter < .5 || (frustum && !frustum.intersectsSphere(bounds))) {
          if (rock?.visible) {
            scene.remove(rock);
            releaseRock(rock);
            rocks[index] = undefined;
          }
          continue;
        }
        if (!rock) {
          rock = rocks[index] = nucleus(body, radianceScale, planetGain);
          scene.add(rock);
        }
        rock.visible = true;
        rock.position.set(...position);
        rock.rotation.set(.37, TAU * (hours % body.periodHours) / body.periodHours, .24);
        inverse.copy(rock.quaternion).invert();
        const { flux } = rock.material.uniforms;
        for (const [i, shadow] of rock.shadows.entries()) {
          const light = lights[i];
          if (!light || light.irradiance <= 0) {
            flux.value[i].setScalar(0);
            shadow.reset();
            continue;
          }
          const direction = delta.set(...light.position).sub(rock.position);
          const distance = direction.length();
          flux.value[i].set(...light.color).multiplyScalar(light.irradiance / (distance * distance));
          direction.normalize().applyQuaternion(inverse);
          shadow.update(renderer, direction, Math.min(1, light.radius / distance));
        }
      }
    },
    draw(renderer: WebGLRenderer, camera: Camera, hours: number, opacity: number) {
      if (!model || !opacity || !model.groups.length) return;
      if (hours !== lastHours) {
        lastHours = hours;
        for (let index = 0; index < model.groups.length; index++) {
          const { belt, comet, tailAxis: axis, centerAt } = model.groups[index];
          const { geometry, points } = batches[index];
          points.position.set(...centerAt(hours));
          const positions = geometry.getAttribute('position') as BufferAttribute;
          const style = geometry.getAttribute('style') as BufferAttribute;
          const array = positions.array as Float32Array;
          for (let i = 0; i < belt.length; i++) writeBeltPosition(belt[i], hours, array, i * 3);
          if (comet) {
            delta.set(...comet.positionAt(hours)).sub(points.position);
            const distance = delta.length();
            const activity = Math.min(1, (axis / distance) ** 2);
            for (let i = 0; i < tailCount; i++) {
              const t = i / tailCount;
              const f = 1 + .68 * activity * axis * t / distance;
              positions.setXYZ(belt.length+i, delta.x*f, delta.y*f, delta.z*f);
              style.setXY(belt.length+i, 6 + t * 16, activity * .54 * (1-t) ** 2);
            }
            style.clearUpdateRanges();
            style.addUpdateRange(belt.length * 2, tailCount * 2);
            style.needsUpdate = true;
          }
          positions.needsUpdate = true;
        }
      }
      material.uniforms.opacity.value = opacity;
      material.uniforms.ratio.value = renderer.getPixelRatio();
      renderer.render(guide, camera);
    },
  };
}
