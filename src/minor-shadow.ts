import { DataTexture, FloatType, Mesh, NearestFilter, OrthographicCamera, PlaneGeometry,
  RGFormat, ShaderMaterial, Vector3,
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

// For a point relative to the caster origin, these three linear forms
// evaluate the projected edge signs for any direction in the cached cone.
const edgeShader = /* glsl */ `
  uniform highp sampler2D planes;
  ivec2 address(int id) {
    return ivec2(3*(id % ${tableWidth}), id / ${tableWidth});
  }
  mat3 basis(int id) {
    ivec2 uv = address(id);
    return mat3(texelFetch(planes,uv,0).xyz,
                texelFetch(planes,uv+ivec2(1,0),0).xyz,
                texelFetch(planes,uv+ivec2(2,0),0).xyz);
  }
  vec3 normalAt(int id) {
    ivec2 uv = address(id);
    return vec3(texelFetch(planes,uv,0).w,
                texelFetch(planes,uv+ivec2(1,0),0).w,
                texelFetch(planes,uv+ivec2(2,0),0).w);
  }
  mat3 halfPlanes(mat3 frame, vec3 relative) {
    return transpose(mat3(cross(relative,frame[1]),
                          cross(relative-frame[1],frame[2]-frame[1]),
                          cross(frame[2],relative)));
  }
`;

// One RGBA8 texel per pair: 24-bit caster index and cone coverage.
// Each invocation has fixed work, even when many shadows overlap.
export const shadowProjection = {
  vertexShader: 'void main(){ gl_Position = vec4(position.xy,0.,1.); }',
  fragmentShader: /* glsl */ `
    ${edgeShader}
    uniform highp sampler2D pairs, receivers;
    uniform int baseRow;
    uniform vec3 axis;
    uniform float chord;
    void main() {
      ivec2 uv = ivec2(gl_FragCoord.xy) - ivec2(0,baseRow);
      ivec2 ids = ivec2(texelFetch(pairs,uv,0).rg);
      ivec2 origin = address(ids.x);
      vec3 p = texelFetch(receivers,origin,0).xyz;
      mat3 frame = basis(ids.y);
      vec3 n = normalAt(ids.y);
      bool blocked = true;
      vec3 upper = vec3(-1e20);
      for (int j=0; j<3; j++) {
        vec3 q = p-frame[0];
        if (j>0) q += texelFetch(receivers,origin+ivec2(j,0),0).xyz;
        mat3 edges = halfPlanes(frame,q);
        mat3 columns = transpose(edges);
        vec3 radius = chord * vec3(length(columns[0]),length(columns[1]),length(columns[2]));
        vec3 mid = edges*axis;
        upper = max(upper,mid+radius);
        blocked = blocked && dot(q,n)>1.01e-5 && all(greaterThan(mid-radius,vec3(1e-10)));
      }
      float coverage = blocked ? 1. : any(lessThan(upper,vec3(-1e-10))) ? 0. : .5;
      ivec3 bytes = ivec3(ids.y, ids.y>>8, ids.y>>16) & 255;
      gl_FragColor = vec4(vec3(bytes)/255.,coverage);
    }`,
};

function indexMap(rows: number) {
  const texture = new DataTexture(new Float32Array(tableWidth*rows*2), tableWidth, rows, RGFormat, FloatType);
  texture.needsUpdate = true;
  return texture;
}

type Records = ReturnType<ReturnType<typeof createFootprints>['build']>;
interface Prediction extends Records {
  axis: number[];
  chord: number;
  band: number;
  samples?: number[][];
}

export function createMinorShadow(receivers: SurfaceTable, casters = receivers) {
  const camera = new OrthographicCamera();
  const bands = Array.from({ length: receivers.rows >= 4 && receivers.rows % 4 === 0 ? 4 : 1 },
    () => ({ axis: new Vector3(), limit: 0, samples: undefined as Vector3[] | undefined }));
  const bandRows = receivers.rows / bands.length;
  const axis = new Vector3();
  const motion = new Vector3();
  // Chord distances on the unit direction sphere. Keep the forecast
  // inside the guard even if the light immediately changes course.
  const guard = .020;
  const lead = .016;
  // Split a broad cone only for binning. The illumination and projection
  // use the same disk directions and equations at every angular size.
  const cones = (center: Vector3, sine: number) => sine > 2*guard
    ? diskDirections(center, sine, diskSamples) : undefined;
  function covered(center: Vector3, limit: number, samples: Vector3[] | undefined,
    current: Vector3[], spread: number) {
    return limit > 0 && current[0].distanceTo(center) + spread <= limit &&
      (!samples || current.every((ray, j) => ray.distanceTo(samples[j]) <= guard));
  }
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
  function forecast(direction: Vector3, spread: number, sine: number) {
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
        axis: predicted.toArray(), chord: spread+guard, guard, samples: cones(predicted, sine)?.map(v => v.toArray()) });
    }
  }

  const baseRow = { value: 0 };
  const rays = Array.from({ length: diskSamples }, () => new Vector3());
  const count = { value: 0 };
  const empty = indexMap(1);
  const ranges = { value: empty };
  const disk = { value: new Vector3() };
  const edges = { value: empty as Texture };
  const pairs = { value: empty };
  let capacity = 0;
  let footprints: ReturnType<typeof createFootprints> | undefined;
  let atlas: WebGLRenderTarget | undefined;
  const project = new Mesh(new PlaneGeometry(2, 2), new ShaderMaterial({
    ...shadowProjection, depthTest: false, depthWrite: false,
    uniforms: { receivers: { value: receivers.texture }, planes: { value: casters.texture },
      baseRow, pairs, axis: { value: axis }, chord: { value: 0 } },
  }));
  project.frustumCulled = false;
  // Sibling faces are distributed across bands, so even a narrow
  // terminator is represented in every band. Each has its own validity
  // cone. Grow all slots together and rebuild if a slot ever overflows.
  function bake(renderer: WebGLRenderer, directions: Vector3[], spread: number, sine: number) {
    const direction = directions[0];
    footprints ??= createFootprints(receivers, casters);
    if (ranges.value === empty) ranges.value = indexMap(receivers.rows);
    // Bias the new cone along rotation. Even a reversal is safe because
    // all rays are checked against the stored axis before reusing a band.

    motion.subVectors(direction, rays[0]);
    for (let i = 0; i < bands.length; i++) {
      const band = bands[i];
      if (covered(band.axis, band.limit, band.samples, directions, spread)) continue;
      const first = i*bandRows*tableWidth;
      const end = Math.min(first+bandRows*tableWidth, receivers.count);
      let chord = spread + guard;
      const cached = ready.get(i);
      ready.delete(i);
      let records: Records;
      let samples = cached?.samples?.map(ray => new Vector3().fromArray(ray));
      if (cached && covered(axis.fromArray(cached.axis), cached.chord, samples, directions, spread)) {
        records = cached;
        chord = cached.chord;
      } else {
        axis.copy(direction);
        if (motion.lengthSq() > 1e-16 && motion.lengthSq() < guard*guard) {
          axis.addScaledVector(motion.clone().normalize(), lead).normalize();
        }
        samples = cones(axis, sine);
        if (!covered(axis, chord, samples, directions, spread)) {
          axis.copy(direction);
          samples = cones(axis, sine);
        }
        records = samples ? footprints.buildSamples(samples, guard, first, end)
          : footprints.build(axis, chord, first, end);
      }
      const height = Math.max(1, Math.ceil(records.count/tableWidth));
      if (!atlas || height > capacity) {
        const limit = Math.floor(renderer.capabilities.maxTextureSize/bands.length);
        if (height > limit) throw Error('Shadow atlas exceeds texture limit');
        capacity = Math.min(limit, Math.ceil(height*1.25));
        atlas?.dispose();
        if (pairs.value !== empty) pairs.value.dispose();
        atlas = new WebGLRenderTarget(tableWidth, capacity*bands.length, {
          depthBuffer: false,
          minFilter: NearestFilter, magFilter: NearestFilter,
        });
        edges.value = atlas.texture;
        pairs.value = indexMap(capacity);
        for (const other of bands) other.limit = 0;
        if (i > 0) { i = -1; continue; }
      }
      const spans = ranges.value.image.data as Float32Array;
      baseRow.value = i*capacity;
      for (let j = first; j < end; j++) {
        spans[2*j] = baseRow.value*tableWidth + records.ranges[2*(j-first)];
        spans[2*j+1] = records.ranges[2*(j-first)+1];
      }
      ranges.value.needsUpdate = true;
      (pairs.value.image.data as Float32Array).set(records.pairs.subarray(0, records.count*2));
      pairs.value.needsUpdate = true;
      project.material.uniforms.chord.value = chord;
      atlas.viewport.set(0, baseRow.value, tableWidth, height);
      renderer.setRenderTarget(atlas);
      renderer.render(project, camera);
      // Stagger the first expiry after a full rebuild.
      const shift = direction.distanceTo(axis);
      band.limit = band.limit ? chord : spread + shift + (chord-spread-shift)*(i+1)/bands.length;
      band.axis.copy(axis);
      band.samples = samples;
    }
  }

  function reset() {
    stopWorker();
    atlas?.dispose();
    atlas = undefined;
    for (const band of bands) band.limit = 0;
    footprints = undefined;
    if (pairs.value !== empty) pairs.value.dispose();
    if (ranges.value !== empty) ranges.value.dispose();
    pairs.value = ranges.value = edges.value = empty;
    rays[0].set(0, 0, 0);
    count.value = 0;
  }
  function dispose() {
    reset();
    empty.dispose();
    project.material.dispose();
    project.geometry.dispose();
  }
  function update(renderer: WebGLRenderer, direction: Vector3, sine: number) {
    if (count.value && rays[0].equals(direction) && disk.value.x === sine) return;
    const spread = sine * Math.sqrt(2 / (1 + Math.sqrt(Math.max(0, 1-sine*sine))));
    const samples = sine === 0 ? 1 : diskSamples;
    const directions = diskDirections(direction, sine, samples);
    if (!count.value || bands.some(band => !covered(band.axis, band.limit, band.samples, directions, spread))) {
      const previous = renderer.getRenderTarget();
      const face = renderer.getActiveCubeFace(), level = renderer.getActiveMipmapLevel();
      const autoClear = renderer.autoClear;
      count.value = 0;
      try {
        renderer.autoClear = false;
        bake(renderer, directions, spread, sine);
      } catch (error) {
        reset();
        throw error;
      } finally {
        renderer.autoClear = autoClear;
        renderer.setRenderTarget(previous, face, level);
      }
    }
    forecast(direction, spread, sine);
    for (const [i, ray] of directions.entries()) rays[i].copy(ray);
    disk.value.set(sine, directions.reduce((v, r) => v+direction.dot(r), 0)/samples, spread);
    count.value = samples;
  }
  return { update, reset, dispose, rays, ranges, edges, count, disk };
}

export const minorShadowShader = /* glsl */ `
  ${edgeShader}
  uniform highp sampler2D rangesA, rangesB, edgesA, edgesB;
  uniform int countA, countB;
  uniform vec3 diskA, diskB;
  uniform vec3 rays[${2*diskSamples}];
  flat in int surface;
  float directLight(highp sampler2D ranges, highp sampler2D edges, int offset, int count, vec3 face, vec3 micro) {
    if (count == 0) return 0.;
    vec3 disk = offset == 0 ? diskA : diskB;
    float fc = dot(face,rays[offset]), mc = dot(micro,rays[offset]);
    if (min(fc,mc) <= -disk.x) return 0.;
    ivec2 uv = ivec2(surface % ${tableWidth},surface / ${tableWidth});
    ivec2 span = ivec2(texelFetch(ranges,uv,0).rg);
    if (span.y == 0 && min(fc,mc) >= disk.x) return mc*disk.y;
    int mask = (1<<count)-1;
    for (int k=span.x; k<span.x+span.y; k++) {
      vec4 record = texelFetch(edges,ivec2(k % ${tableWidth}, k / ${tableWidth}),0);
      if (record.a < .25) continue;
      if (record.a > .75) return 0.;
      ivec3 bytes = ivec3(record.rgb * 255. + .5);
      int id = bytes.x + (bytes.y << 8) + (bytes.z << 16);
      mat3 frame = basis(id);
      vec3 n = normalAt(id);
      vec3 q = local-frame[0];
      float h = dot(q,n);
      if (h <= 0.) continue;
      mat3 forms = halfPlanes(frame,q);
      mat3 columns = transpose(forms);
      vec3 mid = forms*rays[offset];
      vec3 delta = disk.z*vec3(length(columns[0]),length(columns[1]),length(columns[2]));
      if (any(lessThan(mid,-delta))) continue;
      if (all(greaterThan(mid,delta)) && h > 1.01e-5) return 0.;
      for (int i=0; i<count; i++) {
        vec3 d = forms*rays[offset+i];
        if (min(min(d.x,d.y),d.z)>=0. && h > -1e-5*dot(n,rays[offset+i])) mask &= ~(1<<i);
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
