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

  bool blockedByTriangle(int i, vec3 origin, vec3 ray) {
    vec3 a = treeEntry(i).xyz;
    vec3 b = treeEntry(i + 1).xyz - a;
    vec3 c = treeEntry(i + 2).xyz - a;
    vec3 h = cross(ray, c);
    float det = dot(b, h);
    if (abs(det) < 1e-12) return false;
    vec3 d = origin - a;
    vec3 q = cross(d, b);
    vec3 hit = vec3(dot(d, h), dot(ray, q), dot(c, q)) / det;
    // Ignore contact with the receiving triangle itself, in body radii.
    return hit.x >= 0. && hit.y >= 0. && hit.x + hit.y <= 1. && hit.z > .00001;
  }

  float rayVisibility(vec3 origin, vec3 ray) {
    vec3 inv = 1. / mix(vec3(1e-12), ray, greaterThan(abs(ray), vec3(1e-12)));
    int end = int(treeEntry(0).w);
    int node = 0;
    while (node < end) {
      vec4 lo = treeEntry(node), hi = treeEntry(node + 1);
      vec3 a = (lo.xyz - origin - 1e-6) * inv;
      vec3 b = (hi.xyz - origin + 1e-6) * inv;
      vec3 nearT = min(a, b), farT = max(a, b);
      float enter = max(0., max(nearT.x, max(nearT.y, nearT.z)));
      float leave = min(farT.x, min(farT.y, farT.z));
      if (leave >= enter) {
        if (hi.w == 0.) {
          node += 2;
          continue;
        }
        for (int i = 0; i < int(hi.w); i++) {
          if (blockedByTriangle(node + 2 + i * 3, origin, ray)) return 0.;
        }
      }
      node = int(lo.w);
    }
    return 1.;
  }
`;
