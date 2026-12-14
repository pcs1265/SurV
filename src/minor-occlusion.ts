import { DataTexture, FloatType, RGBAFormat, Vector3, type BufferGeometry } from 'three';

export const tableWidth = 512;

// Three positions per face, with the geometric normal in their spare lanes.
// Render vertices retain the original smooth normals for shading.
export function surfaceTable(geometry: BufferGeometry) {
  const pos = geometry.getAttribute('position');
  const count = (geometry.index?.count ?? pos.count) / 3;
  if (!Number.isInteger(count) || count <= 0) throw Error('Expected a nonempty triangle mesh');
  const rows = Math.ceil(count / tableWidth);
  const data = new Float32Array(tableWidth * rows * 12);
  const a = new Vector3(), b = new Vector3(), c = new Vector3();
  for (let i = 0; i < count; i++) {
    for (let j = 0; j < 3; j++) {
      const v = i*3+j;
      const p = j === 0 ? a : j === 1 ? b : c;
      p.fromBufferAttribute(pos, geometry.index?.getX(v) ?? v).toArray(data, 12*i+4*j);
    }
    b.sub(a).cross(c.sub(a)).normalize();
    data[12*i+3] = b.x;
    data[12*i+7] = b.y;
    data[12*i+11] = b.z;
  }
  // A single immutable plane basis per caster, shared across all lights.
  // Subtract in the local frame to retain precision near shared edges.
  const planes = data.slice();
  for (let i = 0; i < count*12; i += 12) {
    for (let j = 0; j < 3; j++) {
      planes[i+4+j] -= data[i+j];
      planes[i+8+j] -= data[i+j];
    }
  }
  const texture = new DataTexture(planes, tableWidth*3, rows, RGBAFormat, FloatType);
  texture.needsUpdate = true;
  return { data, count, rows, texture };
}

export type SurfaceTable = ReturnType<typeof surfaceTable>;
export type Triangles = Pick < SurfaceTable, 'count' | 'rows' | 'data'>;

const side = 64;
const scale = side/2;

// Reject a pair only when all three vertices are behind the plane.
// Shared vertices are exactly on the plane regardless of rounding.
function inFront(p: Float32Array, i: number, q: Float32Array, j: number) {
  const nx = p[i+3], ny = p[i+7], nz = p[i+11];
  for (let k = j; k < j+12; k += 4) {
    const x = q[k], y = q[k+1], z = q[k+2];
    if ((x === p[i] && y === p[i+1] && z === p[i+2]) ||
        (x === p[i+4] && y === p[i+5] && z === p[i+6]) ||
        (x === p[i+8] && y === p[i+9] && z === p[i+10])) continue;
    if ((x-p[i])*nx + (y-p[i+1])*ny + (z-p[i+2])*nz >= -1e-8) return true;
  }
  return false;
}

// The sign of each projected edge is linear in the light direction.
// A separating edge must still separate at the extremal direction of
// the cone. The squared bound avoids normalizing short mesh edges.
function separates(p: Float32Array, i: number, q: Float32Array, j: number,
  direction: Vector3, sign: number, chordSq: number) {
  for (let k = i; k < i+12; k += 4) {
    const end = k === i+8 ? i : k+4;
    const x = p[k], y = p[k+1], z = p[k+2];
    const dx = sign*(p[end]-x), dy = sign*(p[end+1]-y), dz = sign*(p[end+2]-z);
    const nx = direction.y*dz - direction.z*dy;
    const ny = direction.z*dx - direction.x*dz;
    const nz = direction.x*dy - direction.y*dx;
    const radiusSq = chordSq*(dx*dx+dy*dy+dz*dz);
    let v = j;
    for (; v < j+12; v += 4) {
      const u = q[v]-x, w = q[v+1]-y, h = q[v+2]-z;
      const d = u*nx + w*ny + h*nz;
      if (d >= -1e-10 || d*d <= radiusSq*(u*u+w*w+h*h)) break;
    }
    if (v === j+12) return true;
  }
  return false;
}

// A projected interval can move by at most distance * tan(halfAngle).
// Bin only entry faces. The grid is rebuilt at cone crossings, never on
// camera motion. Exact half planes and disk coverage are evaluated on GPU.
export function createFootprints(receivers: Triangles, casters: Triangles) {
  const layers = 16;
  const head = new Int32Array(side*side*layers);
  const ceiling = new Float32Array(side*side);
  const seen = new Int32Array(casters.count);
  const bounds = new Float32Array(casters.count*5);
  let links = new Int32Array(casters.count*6);
  let pairs = new Uint32Array(4096);
  const ranges = new Uint32Array(tableWidth*receivers.rows*2);
  const x = new Vector3(), y = new Vector3();
  const lastAxis = new Vector3();
  let lastChord = -1;
  function build(axis: Vector3, chord: number, first = 0, end = receivers.count) {
    const cosine = 1-chord*chord/2;
    const slope = cosine > 0 ? Math.sqrt(1-cosine*cosine)/cosine : Infinity;
    x.set(0, 1, 0);
    if (Math.abs(axis.y) > .95) x.set(1, 0, 0);
    x.cross(axis).normalize();
    y.crossVectors(axis, x);
    const reuseGrid = lastChord === chord && lastAxis.equals(axis);
    if (!reuseGrid) {
      head.fill(-1);
      ceiling.fill(-Infinity);
    }
    seen.fill(-1);
    let cursor = 0, count = 0;
    for (const binning of [true, false]) {
      if (binning && reuseGrid) continue;
      const table = binning ? casters : receivers;
      const p = table.data;
      for (let face = binning ? 0 : first; face < (binning ? table.count : end); face++) {
        const i = face*12;
        if (!binning) {
          ranges[2*(face-first)] = count;
          ranges[2*(face-first)+1] = 0;
        }
        const dot = p[i+3]*axis.x+p[i+7]*axis.y+p[i+11]*axis.z;
        if (binning ? dot > chord : dot < -chord) continue;
        let l = Infinity, r = -Infinity, b = Infinity, t = -Infinity, near = Infinity, far = -Infinity;
        for (let v = i; v < i+12; v += 4) {
          const u = p[v]*x.x+p[v+1]*x.y+p[v+2]*x.z;
          const w = p[v]*y.x+p[v+1]*y.y+p[v+2]*y.z;
          const d = p[v]*axis.x+p[v+1]*axis.y+p[v+2]*axis.z;
          l = Math.min(l, u); r = Math.max(r, u); b = Math.min(b, w); t = Math.max(t, w);
          near = Math.min(near, d); far = Math.max(far, d);
        }
        // Split padding at zero axial depth. For any forward pair the
        // two pads together bound its maximum relative displacement.
        const pad = cosine <= 0 ? 2 : Math.max(0, binning ? far : -near)*slope+1e-6;
        const left = Math.max(0, Math.min(side-1, Math.floor((1+l-pad)*scale)));
        const right = Math.max(0, Math.min(side-1, Math.floor((1+r+pad)*scale)));
        const bottom = Math.max(0, Math.min(side-1, Math.floor((1+b-pad)*scale)));
        const top = Math.max(0, Math.min(side-1, Math.floor((1+t+pad)*scale)));
        const slice = cosine <= 0 ? 0 : Math.min(layers-1, Math.max(0,
          Math.floor((1+(binning ? far+1e-6 : near))*layers/2)));
        if (binning) {
          const k = face*5;
          bounds[k] = l; bounds[k+1] = r; bounds[k+2] = b; bounds[k+3] = t; bounds[k+4] = far;
        }
        for (let v = bottom; v <= top; v++) for (let u = left; u <= right; u++) {
          const cell = v*side+u;
          if (binning) {
            if (cursor === links.length) {
              const next = new Int32Array(cursor*2);
              next.set(links);
              links = next;
            }
            links[cursor] = face;
            ceiling[cell] = Math.max(ceiling[cell], far);
            links[cursor+1] = head[cell*layers+slice];
            head[cell*layers+slice] = cursor;
            cursor += 2;
            continue;
          }
          // Skip entire depth slices behind the receiver.
          if (ceiling[cell] < near-1e-6 && cosine > 0) continue;
          for (let z = slice; z < layers; z++) for (let link = head[cell*layers+z]; link >= 0; link = links[link+1]) {
            const blocker = links[link];
            if (seen[blocker] === face) continue;
            seen[blocker] = face;
            const k = 5*blocker;
            const depth = bounds[k+4]-near;
            if (depth < -1e-6 && cosine > 0) continue;
            const margin = cosine > 0 ? Math.max(0, depth)*slope+1e-6 : Infinity;
            if (bounds[k] > r+margin || bounds[k+1] < l-margin || bounds[k+2] > t+margin || bounds[k+3] < b-margin) continue;
            if (!inFront(p, i, casters.data, 12*blocker) || !inFront(casters.data, 12*blocker, p, i)) continue;
            if (separates(p, i, casters.data, 12*blocker, axis, 1, chord*chord) ||
                separates(casters.data, 12*blocker, p, i, axis, -1, chord*chord)) continue;
            if (count*2 === pairs.length) {
              const next = new Uint32Array(pairs.length*2);
              next.set(pairs);
              pairs = next;
            }
            pairs[count*2] = face;
            pairs[count*2+1] = blocker;
            count++;
          }
        }
        if (!binning) ranges[2*(face-first)+1] = count-ranges[2*(face-first)];
      }
    }
    lastAxis.copy(axis);
    lastChord = chord;
    return { pairs, ranges, count };
  }
  // For widely separated disk samples the cone between them is mostly
  // empty. Union just the swept footprints of the actual sample rays.
  function buildSamples(directions: readonly Vector3[], guard: number, first: number, end: number) {
    const runs = directions.map(ray => {
      const run = build(ray, guard, first, end);
      return { pairs: run.pairs.slice(0, run.count*2), ranges: run.ranges.slice(0, (end-first)*2) };
    });
    seen.fill(-1);
    let count = 0;
    for (let face = first; face < end; face++) {
      const offset = 2*(face-first);
      ranges[offset] = count;
      for (const run of runs) {
        const start = run.ranges[offset], stop = start + run.ranges[offset+1];
        for (let i = start; i < stop; i++) {
          const blocker = run.pairs[2*i+1];
          if (seen[blocker] === face) continue;
          seen[blocker] = face;
          if (2*count === pairs.length) {
            const next = new Uint32Array(2*pairs.length);
            next.set(pairs);
            pairs = next;
          }
          pairs[2*count] = face;
          pairs[2*count+1] = blocker;
          count++;
        }
      }
      ranges[offset+1] = count - ranges[offset];
    }
    return { pairs, ranges, count };
  }
  return { build, buildSamples };
}
