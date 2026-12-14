import { DataTexture, GLSL3, Mesh, NearestFilter, OrthographicCamera, PlaneGeometry,
  RGIntegerFormat, RGBAIntegerFormat, ShaderMaterial, UnsignedIntType, Vector3,
  WebGLRenderTarget, type Texture, type WebGLRenderer } from 'three';
import { createFootprints, tableWidth, type SurfaceTable } from './minor-occlusion';

export const diskSamples = 9;

export function diskDirections(center: Vector3, angularSine: number, count: number) {
  const axis = Math.abs(center.y) < .95 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0);
  const x = axis.cross(center).normalize();
  const y = new Vector3().crossVectors(center, x);
  // Equal projected area per sample, with opposite pairs to preserve
  // symmetry and the center ray covering the innermost disk.
  return Array.from({ length: count }, (_, i) => {
    if (!i) return center.clone();
    const pair = Math.floor((i - 1) / 2);
    const r = angularSine * Math.sqrt((2 * pair + 2) / count);
    const angle = pair * Math.PI * .38196601125 + (i % 2) * Math.PI;
    return center.clone().multiplyScalar(Math.sqrt(1 - r*r))
      .addScaledVector(x, r * Math.cos(angle)).addScaledVector(y, r * Math.sin(angle));
  });
}

// Store three linear edge equations in barycentric coordinates. Each
// coefficient is itself a vector: dotting with any direction inside the
// cone gives its signed projected distance, without re-projecting geometry.
const projectShader = /* glsl */ `
  uniform highp usampler2D pairs;
  uniform int baseRow;
  uniform highp sampler2D receivers, casters;
  layout(location=0) out highp uvec4 edge0;
  layout(location=1) out highp uvec4 edge1;
  layout(location=2) out highp uvec4 edge2;
  ivec2 address(int id) {
    return ivec2(3*(id % ${tableWidth}),id / ${tableWidth});
  }
  void main() {
    ivec2 uv = ivec2(gl_FragCoord.xy);
    ivec2 ids = ivec2(texelFetch(pairs,ivec2(uv.x/3,uv.y-baseRow),0).rg);
    vec3 p = texelFetch(receivers,address(ids.x)+ivec2(uv.x%3,0),0).xyz;
    ivec2 base = address(ids.y);
    vec4 a = texelFetch(casters,base,0);
    vec4 b = texelFetch(casters,base+ivec2(1,0),0);
    vec4 c = texelFetch(casters,base+ivec2(2,0),0);
    vec3 n = -vec3(a.w,b.w,c.w);
    vec3 u = a.xyz-p, v = b.xyz-p, w = c.xyz-p;
    // h is positive toward the light. The second spare lane stores
    // the reciprocal area for the minimum hit-distance test.
    float area = length(cross(b.xyz-a.xyz,c.xyz-a.xyz));
    edge0 = floatBitsToUint(vec4(cross(v,u),dot(u,n)));
    edge1 = floatBitsToUint(vec4(cross(w,v),1e-5/max(area,1e-30)));
    edge2 = floatBitsToUint(vec4(cross(u,w),0.));
  }
`;

// Trim wholly clear spans and cache full-disk occlusion over the entire
// angular interval. Only mixed footprints need a per-fragment edge test.
const classifyShader = /* glsl */ `
  uniform highp usampler2D source, edges[3];
  uniform int firstRow, baseRow;
  uniform vec3 axis;
  uniform float chord;
  layout(location=0) out highp uvec4 span;
  vec2 interval(vec3 edge) {
    float radius = length(edge)*chord;
    return dot(edge,axis) + vec2(-radius,radius);
  }
  vec2 bounds(highp usampler2D tex, ivec2 uv) {
    vec2 a = interval(uintBitsToFloat(texelFetch(tex,uv,0)).xyz);
    vec2 b = interval(uintBitsToFloat(texelFetch(tex,uv+ivec2(1,0),0)).xyz);
    vec2 c = interval(uintBitsToFloat(texelFetch(tex,uv+ivec2(2,0),0)).xyz);
    return vec2(min(a.x,min(b.x,c.x)),max(a.y,max(b.y,c.y)));
  }
  void main() {
    ivec2 run = ivec2(texelFetch(source,ivec2(gl_FragCoord.xy)-ivec2(0,firstRow),0).rg);
    run.x += baseRow * ${tableWidth};
    span = uvec4(0);
    for (int i=run.x; i<run.x+run.y; i++) {
      ivec2 p = ivec2(3*(i % ${tableWidth}),i / ${tableWidth});
      vec2 a = bounds(edges[0],p), b = bounds(edges[1],p), c = bounds(edges[2],p);
      if (min(a.y,min(b.y,c.y)) < -1e-10) continue;
      if (min(a.x,min(b.x,c.x)) > 1e-10) {
        float h = min(uintBitsToFloat(texelFetch(edges[0],p,0).w),
          min(uintBitsToFloat(texelFetch(edges[0],p+ivec2(1,0),0).w),
              uintBitsToFloat(texelFetch(edges[0],p+ivec2(2,0),0).w)));
        if (h > 1.01e-5) { span = uvec4(0,0,1,0); return; }
      }
      if (span.y == 0u) span.x = uint(i);
      span.y = uint(i+1)-span.x;
    }
  }
`;

function indexMap(data: Uint32Array, rows: number) {
  const texture = new DataTexture(data, tableWidth, rows, RGIntegerFormat, UnsignedIntType);
  texture.needsUpdate = true;
  return texture;
}

type Records = ReturnType<ReturnType<typeof createFootprints>['build']>;
interface Prediction extends Records {
  axis: number[];
  chord: number;
  band: number;
}

export function createMinorShadow(receivers: SurfaceTable, casters = receivers) {
  const camera = new OrthographicCamera();
  const bands = Array.from({ length: receivers.rows >= 4 && receivers.rows % 4 === 0 ? 4 : 1 },
    () => ({ axis: new Vector3(), limit: 0 }));
  const bandRows = receivers.rows / bands.length;
  const axis = new Vector3();
  const motion = new Vector3();
  // Chord distances on the unit direction sphere. Keep the forecast
  // inside the guard even if the light immediately changes course.
  const guard = .020;
  const lead = .016;
  let worker: Worker | undefined;
  let unavailable = false;
  const pending = new Set<number>();
  const ready = new Map<number, Prediction>();

  function stopWorker() {
    if (worker) {
      worker.onmessage = null;
      worker.onerror = null;
      worker.terminate();
    }
    worker = undefined;
    pending.clear();
    ready.clear();
  }

  // Forecast work only for moving lights. The worker owns no renderer
  // state. A late or inaccurate prediction cannot change visibility.
  function forecast(direction: Vector3, spread: number) {
    if (unavailable || receivers !== casters || bands.length === 1 || typeof Worker === 'undefined') return;
    motion.subVectors(direction, rays[0]);
    const step = motion.length();
    if (step < 1e-8 || step >= guard) return;
    if (!worker) {
      try {
        worker = new Worker(new URL('./minor-shadow-worker.ts', import.meta.url), { type: 'module' });
        worker.onmessage = ({ data }: MessageEvent<Prediction>) => {
          pending.delete(data.band);
          ready.set(data.band, data);
        };
        worker.onerror = () => {
          unavailable = true;
          stopWorker();
        };
        const { data, count, rows } = receivers;
        worker.postMessage({ data, count, rows });
      } catch {
        unavailable = true;
        stopWorker();
        return;
      }
    }
    motion.normalize();
    for (const [i, band] of bands.entries()) {
      if (pending.has(i) || ready.has(i)) continue;
      // Distance to the forward intersection with this band's cone.
      const delta = band.axis.clone().sub(direction);
      const along = delta.dot(motion);
      const radius = Math.max(0, band.limit-spread);
      const exit = along+Math.sqrt(Math.max(0, radius*radius-delta.lengthSq()+along*along));
      const predicted = direction.clone().addScaledVector(motion, exit+lead).normalize();
      const first = i*bandRows*tableWidth;
      pending.add(i);
      worker.postMessage({ band: i, first, end: Math.min(first+bandRows*tableWidth, receivers.count),
        axis: predicted.toArray(), chord: spread+guard });
    }
  }

  const baseRow = { value: 0 };
  const firstRow = { value: 0 };
  const rays = Array.from({ length: diskSamples }, () => new Vector3());
  const count = { value: 0 };
  const empty = indexMap(new Uint32Array(tableWidth*2), 1);
  const source = { value: empty };
  const ranges = { value: empty as Texture };
  const disk = { value: new Vector3() };
  const masks = new WebGLRenderTarget(tableWidth, receivers.rows, {
    depthBuffer: false, type: UnsignedIntType, format: RGBAIntegerFormat,
    minFilter: NearestFilter, magFilter: NearestFilter,
  });
  const edges = { value: [empty, empty, empty] as Texture[] };
  const pairs = { value: empty };
  let capacity = 0;
  let footprints: ReturnType<typeof createFootprints> | undefined;
  let atlas: WebGLRenderTarget | undefined;
  const project = new Mesh(new PlaneGeometry(2, 2), new ShaderMaterial({
    glslVersion: GLSL3, depthTest: false, depthWrite: false,
    uniforms: { receivers: { value: receivers.texture }, casters: { value: casters.texture }, baseRow, pairs },
    vertexShader: 'void main(){gl_Position = vec4(position.xy, 0., 1.);}',
    fragmentShader: projectShader,
  }));
  project.frustumCulled = false;
  const classify = new Mesh(project.geometry, new ShaderMaterial({
    glslVersion: GLSL3, depthTest: false, depthWrite: false,
    uniforms: { source, edges, firstRow, baseRow, axis: { value: axis }, chord: { value: 0 } },
    vertexShader: project.material.vertexShader, fragmentShader: classifyShader,
  }));
  classify.frustumCulled = false;
  // Sibling faces are distributed across bands, so even a narrow
  // terminator is represented in every band. Each has its own validity
  // cone. Grow all slots together and rebuild if a slot ever overflows.
  function bake(renderer: WebGLRenderer, direction: Vector3, spread: number) {
    footprints ??= createFootprints(receivers, casters);
    if (source.value === empty) {
      source.value = indexMap(new Uint32Array(tableWidth*bandRows*2), bandRows);
    }
    // Bias the new cone along rotation. Even a reversal is safe because
    // all rays are checked against the stored axis before reusing a band.

    motion.subVectors(direction, rays[0]);
    for (let i = 0; i < bands.length; i++) {
      const band = bands[i];
      if (direction.distanceTo(band.axis) + spread <= band.limit) continue;
      firstRow.value = i*bandRows;
      const first = firstRow.value*tableWidth;
      const end = Math.min(first+bandRows*tableWidth, receivers.count);
      let chord = spread + guard;
      const cached = ready.get(i);
      ready.delete(i);
      let records: Records;
      if (cached && direction.distanceTo(axis.fromArray(cached.axis)) + spread <= cached.chord) {
        records = cached;
        chord = cached.chord;
      } else {
        axis.copy(direction);
        if (motion.lengthSq() > 1e-16 && motion.lengthSq() < guard*guard) {
          axis.addScaledVector(motion.clone().normalize(), lead).normalize();
        }
        records = footprints.build(axis, chord, first, end);
      }
      const height = Math.max(1, Math.ceil(records.count/tableWidth));
      if (!atlas || height > capacity) {
        const limit = Math.floor(renderer.capabilities.maxTextureSize/bands.length);
        if (height > limit) throw Error('Shadow atlas exceeds texture limit');
        capacity = Math.min(limit, Math.ceil(height*1.25));
        atlas?.dispose();
        if (pairs.value !== empty) pairs.value.dispose();
        atlas = new WebGLRenderTarget(tableWidth*3, capacity*bands.length, {
          count: 3, depthBuffer: false, type: UnsignedIntType, format: RGBAIntegerFormat,
          minFilter: NearestFilter, magFilter: NearestFilter,
        });
        edges.value = atlas.textures;
        pairs.value = indexMap(new Uint32Array(tableWidth*capacity*2), capacity);
        for (const other of bands) other.limit = 0;
        if (i > 0) { i = -1; continue; }
      }
      (source.value.image.data as Uint32Array).set(records.ranges.subarray(0, tableWidth*bandRows*2));
      source.value.needsUpdate = true;
      (pairs.value.image.data as Uint32Array).set(records.pairs.subarray(0, records.count*2));
      pairs.value.needsUpdate = true;
      baseRow.value = i*capacity;
      atlas.viewport.set(0, baseRow.value, tableWidth*3, height);
      renderer.setRenderTarget(atlas);
      renderer.render(project, camera);
      classify.material.uniforms.chord.value = chord;
      masks.viewport.set(0, firstRow.value, tableWidth, bandRows);
      renderer.setRenderTarget(masks);
      renderer.render(classify, camera);
      // Stagger the first expiry after a full rebuild.
      const shift = direction.distanceTo(axis);
      band.limit = band.limit ? chord : spread + shift + (chord-spread-shift)*(i+1)/bands.length;
      band.axis.copy(axis);
    }
    ranges.value = masks.texture;
  }

  function reset() {
    stopWorker();
    atlas?.dispose();
    atlas = undefined;
    for (const band of bands) band.limit = 0;
    footprints = undefined;
    if (pairs.value !== empty) pairs.value.dispose();
    if (source.value !== empty) source.value.dispose();
    masks.dispose();
    source.value = empty;
    pairs.value = ranges.value = empty;
    edges.value = [empty, empty, empty];
    rays[0].set(0, 0, 0);
    count.value = 0;
  }
  function dispose() {
    reset();
    empty.dispose();
    classify.material.dispose();
    project.material.dispose();
    project.geometry.dispose();
  }
  function update(renderer: WebGLRenderer, direction: Vector3, sine: number) {
    if (count.value && rays[0].equals(direction) && disk.value.x === sine) return;
    const spread = sine * Math.sqrt(2 / (1 + Math.sqrt(Math.max(0, 1-sine*sine))));
    if (!count.value || bands.some(band => direction.distanceTo(band.axis) + spread > band.limit)) {
      const previous = renderer.getRenderTarget();
      const face = renderer.getActiveCubeFace(), level = renderer.getActiveMipmapLevel();
      const autoClear = renderer.autoClear;
      count.value = 0;
      try {
        renderer.autoClear = false;
        bake(renderer, direction, spread);
      } catch (error) {
        reset();
        throw error;
      } finally {
        renderer.autoClear = autoClear;
        renderer.setRenderTarget(previous, face, level);
      }
    }
    const samples = sine === 0 ? 1 : diskSamples;
    forecast(direction, spread);
    const directions = diskDirections(direction, sine, samples);
    for (const [i, ray] of directions.entries()) rays[i].copy(ray);
    disk.value.set(sine, directions.reduce((v, r) => v+direction.dot(r), 0)/samples, spread);
    count.value = samples;
  }
  return { update, reset, dispose, rays, ranges, edges, count, disk };
}

export const minorShadowShader = /* glsl */ `
  uniform highp usampler2D rangesA, rangesB, edgesA[3], edgesB[3];
  uniform int countA, countB;
  uniform vec3 diskA, diskB;
  uniform vec3 rays[${2*diskSamples}];
  flat in int surface;
  varying vec3 weights;
  vec4 equation(highp usampler2D table, ivec2 uv) {
    return weights.x * uintBitsToFloat(texelFetch(table,uv,0))
         + weights.y * uintBitsToFloat(texelFetch(table,uv+ivec2(1,0),0))
         + weights.z * uintBitsToFloat(texelFetch(table,uv+ivec2(2,0),0));
  }
  float directLight(highp usampler2D ranges, highp usampler2D edges[3], int offset, int count, vec3 face, vec3 micro) {
    if (count == 0) return 0.;
    vec3 disk = offset == 0 ? diskA : diskB;
    float fc = dot(face,rays[offset]), mc = dot(micro,rays[offset]);
    if (min(fc,mc) <= -disk.x) return 0.;
    ivec2 uv = ivec2(surface % ${tableWidth},surface / ${tableWidth});
    ivec3 span = ivec3(texelFetch(ranges,uv,0).rgb);
    if (span.z != 0) return 0.;
    if (span.y == 0 && min(fc,mc) >= disk.x) return mc*disk.y;
    int mask = (1<<count)-1;
    for (int k=span.x; k<span.x+span.y; k++) {
      ivec2 p = ivec2(3*(k % ${tableWidth}), k / ${tableWidth});
      vec4 a = equation(edges[0],p);
      if (a.w <= 0.) continue;
      vec4 b = equation(edges[1],p);
      vec3 c = equation(edges[2],p).xyz;
      mat3 planes = transpose(mat3(a.xyz,b.xyz,c));
      vec3 mid = planes*rays[offset];
      vec3 delta = disk.z*vec3(length(a.xyz),length(b.xyz),length(c));
      if (any(lessThan(mid,-delta))) continue;
      if (all(greaterThan(mid,delta)) && a.w > 1.01e-5) return 0.;
      for (int i=0; i<count; i++) {
        vec3 d = planes*rays[offset+i];
        if (min(min(d.x,d.y),d.z)>=0. && a.w > b.w*(d.x+d.y+d.z)) mask &= ~(1<<i);
      }
      if (mask == 0) return 0.;
    }
    if (mask == (1<<count)-1 && min(fc,mc) >= disk.x) return mc*disk.y;
    float sum = 0.;
    for (int i=0; i<count; i++) {
      vec3 ray = rays[offset+i];
      if ((mask & (1<<i))!=0 && dot(face,ray)>0.) sum += max(0.,dot(micro,ray));
    }
    return sum / float(count);
  }
`;
