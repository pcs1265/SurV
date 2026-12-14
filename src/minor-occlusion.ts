import { DataTexture, FloatType, RGBAFormat, type BufferGeometry } from 'three';

// unitSphere emits the four children of each face consecutively. Group
// those ranges directly, keeping the index order of the rendered mesh.
// Each box stores its subtree end so a shader can skip it without a stack.
export function createOcclusionTree(geometry: BufferGeometry) {
  const position = geometry.getAttribute('position');
  const index = geometry.index;
  const triangles = (index?.count ?? position.count) / 3;
  if (!Number.isInteger(triangles) || triangles <= 0) throw new Error('Expected a nonempty triangle mesh');
  const width = 1024;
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
    }
    data[node+3] = cursor / 4;
    return node;
  }
  write(0, triangles);
  const texture = new DataTexture(data, width, height, RGBAFormat, FloatType);
  texture.needsUpdate = true;
  return texture;
}

export const minorOcclusionShader = /* glsl */ `
  uniform highp sampler2D occlusionTree;

  vec4 treeEntry(int i) {
    int width = textureSize(occlusionTree, 0).x;
    return texelFetch(occlusionTree, ivec2(i % width, i / width), 0);
  }

  // Resolve all ambiguous disk rays together. The triangle and ray
  // origin are common, so only the edge-plane tests vary across rays.
  int rejectBlocked(int i, vec3 origin, int offset, int count, int mask, vec3 axis, float chord) {
    vec3 a = treeEntry(i).xyz - origin;
    vec3 b = treeEntry(i + 1).xyz - origin;
    vec3 c = treeEntry(i + 2).xyz - origin;
    vec3 ab = cross(a, b), bc = cross(b, c), ca = cross(c, a);
    float height = dot(a, cross(b-a, c-a));
    mat3 edges = transpose(mat3(ab, bc, ca)) * sign(height);
    // Reject the whole stellar disk when it lies beyond any triangle edge.
    vec3 center = edges * axis;
    vec3 radius = chord * vec3(length(ab), length(bc), length(ca));
    if (any(lessThan(center, -radius))) return mask;
    vec3 lower = center - radius;
    // The hit distance is the triple product divided by the sum of the
    // three projected edge weights. Exclude the receiving face itself.
    const float minHit = .00001;
    float distanceBound = abs(height) / minHit;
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
    int end = int(treeEntry(0).w);
    int node = 0;
    while (node < end) {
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
    }
    return mask;
  }
`;
