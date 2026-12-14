import { BufferAttribute, BufferGeometry, Color, CustomBlending, IcosahedronGeometry, Mesh,
  OneFactor, OneMinusSrcAlphaFactor, Points, Quaternion, Scene, ShaderMaterial, SrcAlphaFactor, Vector2, Vector3,
  ZeroFactor, Sphere, Frustum, Matrix4, type Camera, type WebGLRenderer } from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { createMinorShadow, diskSamples, minorShadowShader } from './minor-shadow';
import { surfaceTable } from './minor-occlusion';
import { minorTerrain } from './minor-terrain';
import type { MinorBody, MinorScene } from './minor-bodies';
import { writeBeltPosition, type BeltParticle } from './asteroid-population';
import { allocateVisibleSamples, guideSampleBudget, guideSampleGrowthLimit, projectedAnnulusArea, sampleDemand, pointGuideBlend, fieldGuideBlend, guideFadeStep, approachGuideFade, guidePointOpacity } from './asteroid-lod';
import { createAsteroidDensityField } from './asteroid-density-field';
import type { SceneLight } from './space-scene';
import { auInSceneUnits, earthRadiusKm } from './stellar-system';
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
    return { geometry, points, samples: [] as BeltParticle[][], fades: [] as number[][], capacity: 0, count: -1,
      field: undefined as ReturnType<typeof createAsteroidDensityField> | undefined };
  });
  batches[1].points.visible = false;
  const tailCount = 80;
  const delta = new Vector3();
  const inverse = new Quaternion();
  const bounds = new Sphere();
  let lastHours = NaN, lastGuideMs = NaN;
  const viewport = new Vector2();
  const clip = new Frustum(), clipMatrix = new Matrix4();
  let demand = new Float64Array(0), remainders = new Float64Array(0), wanted = new Uint32Array(0);
  let areaByAnnulus = new Float64Array(0), pointBlend = new Float64Array(0), lastBlend = new Float64Array(0);
  function releaseRock(rock: ReturnType<typeof nucleus>) {
    for (const shadow of rock.shadows) shadow.dispose();
    rock.receivers.texture.dispose();
    rock.geometry.dispose();
    rock.material.dispose();
  }
  function release() {
    for (const batch of batches) {
      batch.geometry.dispose();
      if(batch.field) {
        guide.remove(batch.field.mesh);
        batch.field.dispose();
        batch.field=undefined;
      }
    }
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
      batch.samples = [];
      batch.fades = [];
      batch.capacity = 0;
      batch.count = -1;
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
      lastHours = lastGuideMs = NaN;
      if (!next) return;

      const annulusCount = next.groups.reduce((n,g) => n + g.annuli.length, 0);
      demand = new Float64Array(annulusCount);
      remainders = new Float64Array(annulusCount);
      wanted = new Uint32Array(annulusCount);
      areaByAnnulus = new Float64Array(annulusCount);
      pointBlend = new Float64Array(annulusCount);
      lastBlend = new Float64Array(annulusCount);
      for (let index = 0; index < next.groups.length; index++) {
        const batch = batches[index];
        batch.samples = next.groups[index].annuli.map(() => []);
        batch.fades = next.groups[index].annuli.map(() => []);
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
    draw(renderer: WebGLRenderer, camera: Camera, hours: number, opacity: number, constrained = false, nowMs = performance.now()) {
      if (!model || !opacity || !model.groups.length) { lastGuideMs=NaN; return false; }
      const fadeStep=guideFadeStep(lastGuideMs,nowMs);
      lastGuideMs=nowMs;
      renderer.getDrawingBufferSize(viewport);
      const screenPixels = viewport.x * viewport.y;
      const perspective = camera.projectionMatrix.elements[15] === 0;
      const focalPixels = viewport.y * camera.projectionMatrix.elements[5] * .5;
      clip.setFromProjectionMatrix(clipMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
      let slot = 0;
      for (let index = 0; index < model.groups.length; index++) {
        const group = model.groups[index], batch = batches[index];
        batch.points.position.set(...group.centerAt(hours));
        bounds.center.copy(batch.points.position);
        const depth = -delta.copy(bounds.center).applyMatrix4(camera.matrixWorldInverse).z;
        for (const annulus of group.annuli) {
          const inner = annulus.axis-annulus.width, outer = annulus.axis+annulus.width;
          bounds.radius = outer * auInSceneUnits;
          const area = clip.intersectsSphere(bounds) ? projectedAnnulusArea(inner*auInSceneUnits,
            bounds.radius, depth, focalPixels, screenPixels, perspective) : 0;
          const blend = pointGuideBlend(inner*auInSceneUnits,bounds.radius,area,depth,focalPixels,perspective);
          areaByAnnulus[slot]=area;
          pointBlend[slot]=blend;
          demand[slot++] = sampleDemand(annulus.profile.population, inner, outer, area)*blend;
        }
      }
      const budget=Math.floor(guideSampleBudget(viewport.x, viewport.y)*(constrained?.5:1));
      allocateVisibleSamples(demand,budget,wanted,remainders);
      // Retiring points retain their indices until fully transparent. On a
      // smaller budget they may temporarily occupy the old allocation, but
      // no new points are added until space is available. No fade reserve
      // beyond the existing emergency ceiling.
      let active=0;
      for(const batch of batches) for(const list of batch.samples) active+=list.length;
      let growth=guideSampleGrowthLimit, pending=false;
      slot = 0;
      for (let index = 0; index < model.groups.length; index++) {
        const group = model.groups[index], batch = batches[index];
        const { geometry, points, samples, fades } = batch;
        let changed = false, styleChanged = false, fieldVisible=false, count = group.comet ? tailCount : 0;
        const firstSlot=slot;
        for (let j = 0; j < samples.length; j++) {
          const current=slot++;
          const list=samples[j], fade=fades[j], target=wanted[current];
          // Outside the point LOD the opacity multiplier is already zero.
          if(pointBlend[current]===0) {
            active-=list.length;
            changed ||= list.length>0;
            list.length=fade.length=0;
          } else {
            for(let k=0;k<fade.length;k++) {
              const next=approachGuideFade(fade[k],k<target,fadeStep);
              styleChanged ||= next!==fade[k];
              fade[k]=next;
              pending ||= k<target ? next<1 : next>0;
            }
            // Only a transparent suffix is removed; surviving samples never
            // move to different indices, including on a quick zoom reversal.
            while(list.length>target && fade[fade.length-1]===0) {
              list.pop(); fade.pop(); active--; changed=true;
            }
            const additions=Math.max(0,Math.min(growth,target-list.length,budget-active));
            for(let k=0;k<additions;k++) {
              list.push(group.annuli[j].sampleAt(list.length));
              fade.push(0);
            }
            active+=additions; growth-=additions;
            pending ||= list.length<target || additions>0;
            changed ||= additions>0;
          }
          count+=list.length;
          styleChanged ||= lastBlend[current]!==pointBlend[current];
          lastBlend[current]=pointBlend[current];
          let visiblePoints=0;
          for(let k=0;k<Math.min(target,fade.length);k++) visiblePoints+=guidePointOpacity(fade[k]);
          const fieldWeight=fieldGuideBlend(areaByAnnulus[current],visiblePoints,target,pointBlend[current]);
          if(fieldWeight>0 && !batch.field) {
            batch.field=createAsteroidDensityField(group.annuli,group.planeBasis);
            guide.add(batch.field.mesh);
          }
          if(batch.field) batch.field.setWeight(j,fieldWeight);
          fieldVisible ||= fieldWeight>0;
        }
        if(batch.field) {
          batch.field.mesh.visible=fieldVisible;
          batch.field.mesh.position.copy(points.position);
          batch.field.mesh.material.uniforms.opacity.value=opacity;
        }
        points.visible = count > 0;
        if (!count) { geometry.setDrawRange(0,0); batch.count = 0; continue; }
        if (batch.capacity < count) {
          geometry.dispose();
          batch.capacity = 2 ** Math.ceil(Math.log2(count));
          geometry.setAttribute('position', new BufferAttribute(new Float32Array(batch.capacity*3),3));
          geometry.setAttribute('style', new BufferAttribute(new Float32Array(batch.capacity*2),2));
          changed = true;
        }
        const positionsChanged=changed || count !== batch.count || hours !== lastHours;
        if (positionsChanged || styleChanged) {
          const positions = geometry.getAttribute('position') as BufferAttribute;
          const style = geometry.getAttribute('style') as BufferAttribute;
          const array = positions.array as Float32Array;
          let offset = 0;
          const { comet, tailAxis: axis } = group;
          if (comet) {
            delta.set(...comet.positionAt(hours)).sub(points.position);
            const distance = Math.max(1e-9, delta.length());
            const activity = Math.min(1,(axis/distance)**2);
            for (let k=0;k<tailCount;k++) {
              const t = k/tailCount, f = 1+.68*activity*axis*t/distance;
              positions.setXYZ(offset,delta.x*f,delta.y*f,delta.z*f);
              style.setXY(offset++,6+t*16,activity*.54*(1-t)**2);
            }
          }
          for (let j=0;j<samples.length;j++) {
            const list=samples[j], blend=pointBlend[firstSlot+j];
            for (let k=0;k<list.length;k++) {
              if(positionsChanged) writeBeltPosition(list[k],hours,array,offset*3);
              if (changed || count !== batch.count || styleChanged) {
                const size = (k*.618034)%1;
                style.setXY(offset,1.4+size**3*2,(.37+.53*size)*blend*guidePointOpacity(fades[j][k]));
              }
              offset++;
            }
          }
          if(positionsChanged) {
            positions.clearUpdateRanges();
            positions.addUpdateRange(0,count*3);
            positions.needsUpdate = true;
          }
          if (changed || count !== batch.count || styleChanged || comet) {
            style.clearUpdateRanges();
            style.addUpdateRange(0,(changed || count !== batch.count || styleChanged ? count : tailCount)*2);
            style.needsUpdate = true;
          }
          geometry.setDrawRange(0,count);
          batch.count = count;
        }
      }
      lastHours = hours;
      material.uniforms.opacity.value = opacity;
      material.uniforms.ratio.value = renderer.getPixelRatio();
      renderer.render(guide, camera);
      return pending;
    },
  };
}
