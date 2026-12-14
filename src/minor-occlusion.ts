import { DataTexture, FloatType, RedFormat, RGBAFormat, type Matrix3, type BufferGeometry } from 'three';

// unitSphere emits the four children of each face consecutively. Group
// those ranges directly, keeping the index order of the rendered mesh.
// Each box stores its subtree end so a shader can skip it without a stack.
export function createOcclusionTree(geometry: BufferGeometry) {
  const position = geometry.getAttribute('position');
  const index = geometry.index;
  const triangles = (index?.count ?? position.count) / 3;
  if (!Number.isInteger(triangles) || triangles <= 0) throw new Error('Expected a nonempty triangle mesh');
  const width = row;
  // Each leaf holds one group of sibling faces. Two RGBA texels encode
  // each node's bounds, escape index and leaf triangle count.
  const leaves = Math.ceil(triangles / 4);
  const height = Math.ceil((3 * triangles + 2 * (2 * leaves - 1)) / width);
  const data = new Float32Array(width * height * 4);
  let cursor = 0;
  function write(first: number, end: number) {
    const node = cursor;
    cursor += 8;
    if (end - first > 4) {
      // Split on powers of two so no four-face group straddles a box.
      const mid = first + 2 ** Math.floor(Math.log2(end - first - 1));
      const left = write(first, mid);
      const right = write(mid, end);
      for (let i = 0; i < 3; i++) {
        data[node+i] = Math.min(data[left+i], data[right+i]);
        data[node+4+i] = Math.max(data[left+4+i], data[right+4+i]);
      }
    } else {
      data[node+7] = end - first;
      data.fill(Infinity, node, node + 3);
      data.fill(-Infinity, node + 4, node + 7);
      for (let v = first * 3; v < end * 3; v++) {
        const vertex = index ? index.getX(v) : v;
        for (let i = 0; i < 3; i++) {
          const value = position.getComponent(vertex, i);
          data[cursor+i] = value;
          data[node+i] = Math.min(data[node+i], value);
          data[node+4+i] = Math.max(data[node+4+i], value);
        }
        cursor += 4;
      }
      // Use the spare w channels of the three vertex texels for a unit
      // face normal. The light can reject entire leaves before upload.
      for (let k = node + 8; k < cursor; k += 12) {
        const x = data[k+4]-data[k], y = data[k+5]-data[k+1], z = data[k+6]-data[k+2];
        const u = data[k+8]-data[k], v = data[k+9]-data[k+1], w = data[k+10]-data[k+2];
        const a = y*w-z*v, b = z*u-x*w, c = x*v-y*u;
        const len = Math.sqrt(a*a+b*b+c*c) || 1;
        data[k+3] = a/len;
        data[k+7] = b/len;
        data[k+11] = c/len;
      }
    }
    data[node+3] = cursor / 4;
    return node;
  }
  write(0, triangles);
  const texture = new DataTexture(data, width, height, RGBAFormat, FloatType);
  texture.needsUpdate = true;
  return texture;
}

export const shadowTileSide = 96;
const cells = shadowTileSide;
const tileCount = cells * cells;
const row = 1024;

// Project a cut through the tree onto the plane normal to the light.
// In a unit sphere a ray travels at most two radii, so its transverse
// displacement from the central ray cannot exceed 2 sin(angular radius).
export function createShadowTiles(tree: DataTexture) {
  const nodes = tree.image.data as Float32Array;
  const data = new Float32Array(row * 256);
  const texture = new DataTexture(data, row, data.length / row, RedFormat, FloatType);
  const cursors = new Int32Array(tileCount);
  // One five-integer rectangle per leaf at most. A leaf stores two box
  // texels followed by four triangles of three texels each.
  const leafSize = 14;
  const ranges = new Int32Array(Math.ceil(nodes[3] / leafSize) * 5);
  const last = new Float64Array(9);
  let extent = -1;

  function update(view: Matrix3, spread: number) {
    // Once the cone extends beyond a tile in every direction, the
    // lists overlap heavily. Use one shared subtree for every tile.
    if (spread * cells >= 1) {
      if (extent === Infinity) return;
      extent = Infinity;
      for (let i = 0; i <= tileCount; i++) data[i] = tileCount + 1 + i;
      data.fill(0, tileCount + 1, tileCount * 2 + 1);
      texture.needsUpdate = true;
      return;
    }
    const m = view.elements;
    // Leave a small guard band so slow rotations can reuse this index.
    // Bound the movement of every point in the unit sphere using the
    // difference from the stored basis, never from the preceding frame.
    let shiftSq = 0;
    for (let i = 0; i < 9; i++) shiftSq += (m[i] - last[i]) ** 2;
    if (extent !== Infinity && spread <= extent && shiftSq <= (extent - spread) ** 2) return;
    last.set(m);
    extent = spread + .0015;
    const pad = extent * 2 + 1e-5;
    const scale = cells / 2;
    let limit = leafSize;
    let entries = 0;
    // Coarsen the cut if a broad cone or a large mesh fills the index.
    // Even a single root fits, and no subtree is ever dropped.
    for (;;) {
      entries = 0;
      let total = tileCount + 1;
      for (let node = 0; node < nodes[3];) {
        const k = 4 * node;
        const next = nodes[k + 3];
        if (next - node > limit) {
          node += 2;
          continue;
        }
        // An outside ray must enter the closed mesh before it can exit.
        // Keep every leaf that can contain an entry for any disk sample.
        if (nodes[k+7]) {
          let include = false;
          for (let i = k + 11; i < next * 4; i += 12) {
            if (m[2]*nodes[i] + m[5]*nodes[i+4] + m[8]*nodes[i+8] <= extent + 1e-6) {
              include = true;
              break;
            }
          }
          if (!include) { node = next; continue; }
        }
        const dx = (nodes[k+4] - nodes[k]) * .5;
        const dy = (nodes[k+5] - nodes[k+1]) * .5;
        const dz = (nodes[k+6] - nodes[k+2]) * .5;
        const x = nodes[k] + dx, y = nodes[k+1] + dy, z = nodes[k+2] + dz;
        const u = m[0]*x + m[3]*y + m[6]*z + 1;
        const v = m[1]*x + m[4]*y + m[7]*z + 1;
        const du = Math.abs(m[0])*dx + Math.abs(m[3])*dy + Math.abs(m[6])*dz + pad;
        const dv = Math.abs(m[1])*dx + Math.abs(m[4])*dy + Math.abs(m[7])*dz + pad;
        const left = Math.max(0, Math.floor((u-du)*scale));
        const right = Math.min(cells-1, Math.floor((u+du)*scale));
        const bottom = Math.max(0, Math.floor((v-dv)*scale));
        const top = Math.min(cells-1, Math.floor((v+dv)*scale));
        total += (right-left+1)*(top-bottom+1);
        if (total > data.length) break;
        ranges[entries++] = node;
        ranges[entries++] = left;
        ranges[entries++] = right;
        ranges[entries++] = bottom;
        ranges[entries++] = top;
        node = next;
      }
      if (total <= data.length) break;
      limit = 2 * limit + 2;
    }
    // Prefix sums put all candidates for a tile in one contiguous run.
    // The first tileCount + 1 entries store the run boundaries.
    cursors.fill(0);
    for (let i = 0; i < entries; i += 5) {
      for (let y = ranges[i+3]; y <= ranges[i+4]; y++) {
        for (let x = ranges[i+1]; x <= ranges[i+2]; x++) cursors[y*cells+x]++;
      }
    }
    let start = tileCount + 1;
    for (let i = 0; i < tileCount; i++) {
      const count = cursors[i];
      data[i] = cursors[i] = start;
      start += count;
    }
    data[tileCount] = start;
    for (let i = 0; i < entries; i += 5) {
      for (let y = ranges[i+3]; y <= ranges[i+4]; y++) {
        for (let x = ranges[i+1]; x <= ranges[i+2]; x++) data[cursors[y*cells+x]++] = ranges[i];
      }
    }
    texture.needsUpdate = true;
  }
  return { texture, update };
}

export const minorOcclusionShader = /* glsl */ `
  uniform highp sampler2D occlusionTree;

  uniform highp sampler2D tilesA, tilesB;
  int tileEntry(int offset, int i) {
    ivec2 coord = ivec2(i % ${row}, i / ${row});
    return int(offset == 0 ? texelFetch(tilesA, coord, 0).r : texelFetch(tilesB, coord, 0).r);
  }

  vec4 treeEntry(int i) {
    const int width = ${row};
    return texelFetch(occlusionTree, ivec2(i % width, i / width), 0);
  }

  // Resolve all ambiguous disk rays together. The triangle and ray
  // origin are common, so only the edge-plane tests vary across rays.
  int rejectBlocked(int i, vec3 origin, int offset, int count, int mask, vec3 axis, float chord) {
    vec3 a = treeEntry(i).xyz - origin;
    vec3 b = treeEntry(i + 1).xyz - origin;
    vec3 c = treeEntry(i + 2).xyz - origin;
    float height = dot(a, cross(b-a, c-a));
    vec3 ab = cross(a, b), bc = cross(b, c), ca = cross(c, a);
    mat3 edges = -transpose(mat3(ab, bc, ca));
    // Reject the whole stellar disk when it lies beyond any triangle edge.
    vec3 center = edges * axis;
    vec3 radius = chord * vec3(length(ab), length(bc), length(ca));
    if (any(lessThan(center, -radius))) return mask;
    vec3 lower = center - radius;
    // The hit distance is the triple product divided by the sum of the
    // three projected edge weights. Exclude the receiving face itself.
    const float minHit = .00001;
    // Only entry faces can block an outside ray. Exit faces have a
    // nonpositive bound and cannot pass the positive weight test.
    float distanceBound = -height / minHit;
    if (distanceBound <= lower.x + lower.y + lower.z) return mask;
    if (all(greaterThanEqual(lower, vec3(0.))) &&
        distanceBound > dot(center + radius, vec3(1.))) return 0;
    for (int j = 0; j < count; j++) {
      int bit = 1 << j;
      if ((mask & bit) == 0) continue;
      vec3 w = edges * transpose(lightViews[offset+j])[2];
      if (min(w.x, min(w.y, w.z)) >= 0. && distanceBound > w.x + w.y + w.z)
        mask ^= bit;
    }
    return mask;
  }

  int visibleRays(vec3 origin, int offset, int count, float spread, int mask) {
    vec3 ray = transpose(lightViews[offset])[2];
    // A single ambiguous direction needs no cone expansion.
    if ((mask & (mask - 1)) == 0) {
      for (int i = 0; i < count; i++) {
        if ((mask & (1 << i)) != 0) ray = transpose(lightViews[offset+i])[2];
      }
      spread = 0.;
    }
    // Bound changes in projected edge weights by the chord to the limb.
    float chord = spread * sqrt(2. / (1. + sqrt(max(0., 1. - spread * spread))));
    vec3 inv = 1. / mix(vec3(1e-12), ray, greaterThan(abs(ray), vec3(1e-12)));
    vec2 uv = (lightViews[offset] * origin).xy * .5 + .5;
    ivec2 tile = clamp(ivec2(uv * ${cells}.), ivec2(0), ivec2(${cells-1}));
    int id = tile.y * ${cells} + tile.x;
    int slot = tileEntry(offset, id), stop = tileEntry(offset, id+1);
    while (slot < stop) {
      int node = tileEntry(offset, slot++);
      int end = int(treeEntry(node).w);
      do {
        vec4 lo = treeEntry(node), hi = treeEntry(node + 1);
        // A box at distance d can be reached by any of the remaining
        // rays only if it is within d * sin(angular radius) of the axis.
        float margin = spread * length(max(abs(lo.xyz - origin), abs(hi.xyz - origin))) + 1e-6;
        vec3 a = (lo.xyz - origin - margin) * inv;
        vec3 b = (hi.xyz - origin + margin) * inv;
        vec3 nearT = min(a, b), farT = max(a, b);
        float enter = max(0., max(nearT.x, max(nearT.y, nearT.z)));
        float leave = min(farT.x, min(farT.y, farT.z));
        if (leave >= enter) {
          if (hi.w == 0.) {
            node += 2;
            continue;
          }
          for (int i = 0; i < int(hi.w); i++) {
            mask = rejectBlocked(node + 2 + i * 3, origin, offset, count, mask, ray, chord);
            if (mask == 0) return 0;
          }
        }
        node = int(lo.w);
      } while (node < end);
    }
    return mask;
  }
`;
