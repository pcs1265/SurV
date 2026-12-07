import { DataTexture, FloatType, NearestFilter, RGFormat, RGBAFormat, Vector2, WebGLRenderTarget, type Texture, type WebGLRenderer } from 'three';
import type { Vec3 } from './space-scene';

const grid = 256, atlasWidth = 1024;
const cellCount = 6 * grid * grid;
const minMajor = 1 / Math.sqrt(3);

function floatAtlas(data: Float32Array, height: number, format: typeof RGFormat | typeof RGBAFormat = RGBAFormat) {
  const texture = new DataTexture(data, atlasWidth, height, format, FloatType);
  texture.minFilter = texture.magFilter = NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

// Index every cell touched by the angular support, including cube seams.
// These textures store source lists, not rasterized star images.
export function buildStarCells(stars: Float32Array, count: number, focal: number, minimumSize: number) {
  const cells: (number[] | undefined)[] = new Array(cellCount);
  const cell = (x: number) => Math.max(0, Math.min(grid - 1, Math.floor((x + 1) * .5 * grid)));
  for (let index = 0; index < count; index++) {
    const offset = index * 4;
    const direction = stars.subarray(offset, offset + 3);
    const radius = .5 * Math.max(stars[offset + 3], minimumSize) / focal + 2e-6;
    for (let face = 0; face < 6; face++) {
      const axis = Math.floor(face / 2);
      const major = direction[axis] * (face % 2 ? -1 : 1);
      if (major + radius < minMajor) continue;
      const lo = Math.max(minMajor, major - radius), hi = major + radius;
      const a = direction[axis === 0 ? 1 : 0], b = direction[axis === 2 ? 1 : 2];
      const extent = (v: number) => [
        Math.min((v - radius) / lo, (v - radius) / hi),
        Math.max((v + radius) / lo, (v + radius) / hi),
      ];
      const [x0, x1] = extent(a), [y0, y1] = extent(b);
      if (x0 > 1 || x1 < -1 || y0 > 1 || y1 < -1) continue;
      for (let y = cell(y0); y <= cell(y1); y++) for (let x = cell(x0); x <= cell(x1); x++) {
        (cells[(face * grid + y) * grid + x] ??= []).push(index);
      }
    }
  }
  let total = 0;
  for (const list of cells) total += list?.length ?? 0;
  if (total >= 16777216) throw new Error('Star cell atlas exceeds exact float index range');
  const ranges = new Float32Array(atlasWidth * Math.ceil(cellCount / atlasWidth) * 2);
  const indices = new Float32Array(atlasWidth * Math.max(1, Math.ceil(total / (atlasWidth * 4))) * 4);
  let cursor = 0;
  for (let id = 0; id < cellCount; id++) {
    const list = cells[id];
    if (!list) continue;
    ranges[id * 2] = cursor;
    ranges[id * 2 + 1] = list.length;
    indices.set(list, cursor);
    cursor += list.length;
  }
  return { ranges, indices };
}

export function createLensedStarCatalog(renderer: WebGLRenderer, positions: number[], styles: number[], reference: Vec3,
  bakeColors: (position: Vec3, target: WebGLRenderTarget) => void) {
  const count = positions.length / 3, height = Math.max(1, Math.ceil(count / atlasWidth));
  const colorTarget = new WebGLRenderTarget(atlasWidth, height, {
    depthBuffer: false, stencilBuffer: false, minFilter: NearestFilter, magFilter: NearestFilter, generateMipmaps: false,
  });
  const uniforms = {
    lensedStarDirections: { value: null as Texture | null },
    lensedStarColors: { value: colorTarget.texture },
    lensedStarCells: { value: null as Texture | null },
    lensedStarIndices: { value: null as Texture | null },
    lensedStarFocal: { value: 1 },
    lensedStarMinSize: { value: 1 },
  };
  const size = new Vector2(atlasWidth, height);
  let previous: Vec3 | undefined;
  let directions: Float32Array | undefined;
  let indexedFocal = Infinity, indexedMinSize = 0;

  function releaseIndex() {
    uniforms.lensedStarCells.value?.dispose();
    uniforms.lensedStarIndices.value?.dispose();
    uniforms.lensedStarCells.value = uniforms.lensedStarIndices.value = null;
    indexedFocal = Infinity;
    indexedMinSize = 0;
  }

  return {
    uniforms, size,
    prepare(position: Vec3, focal: number, density: number) {
      const f = Math.max(32, focal), minSize = 1 / Math.max(.25, density);
      uniforms.lensedStarFocal.value = f;
      uniforms.lensedStarMinSize.value = minSize;
      if (!previous || position.some((v, i) => v !== previous![i])) {
        directions = new Float32Array(atlasWidth * height * 4);
        for (let index = 0; index < count; index++) {
          const i = index * 3, j = index * 4, kind = styles[i + 2];
          const x = positions[i] - (kind === 0 ? 0 : position[0]);
          const y = positions[i + 1] - (kind === 0 ? 0 : position[1]);
          const z = positions[i + 2] - (kind === 0 ? 0 : position[2]);
          const distance = Math.max(1e-6, Math.hypot(x, y, z));
          directions[j] = x / distance;
          directions[j + 1] = y / distance;
          directions[j + 2] = z / distance;
          let diameter = styles[i] + .75;
          if (kind === 3) {
            const referenceDistance = Math.hypot(positions[i] - reference[0], positions[i + 1] - reference[1], positions[i + 2] - reference[2]);
            const flux = Math.min(40, 2 ** (-1.32877 * (styles[i] - 2.8)) * (referenceDistance / Math.max(distance, .05)) ** 2);
            diameter = 1.2 + .82 * Math.log2(1 + flux);
          }
          directions[j + 3] = diameter;
        }
        uniforms.lensedStarDirections.value?.dispose();
        uniforms.lensedStarDirections.value = floatAtlas(directions, height);
        renderer.initTexture(uniforms.lensedStarDirections.value);
        bakeColors(position, colorTarget);
        previous = [position[0], position[1], position[2]];
        releaseIndex();
      }
      if (f < indexedFocal || minSize > indexedMinSize) {
        indexedFocal = 2 ** Math.floor(Math.log2(f));
        indexedMinSize = Math.ceil(minSize * 2) / 2;
        const { ranges, indices } = buildStarCells(directions!, count, indexedFocal, indexedMinSize);
        uniforms.lensedStarCells.value?.dispose();
        uniforms.lensedStarIndices.value?.dispose();
        uniforms.lensedStarCells.value = floatAtlas(ranges, ranges.length / (atlasWidth * 2), RGFormat);
        uniforms.lensedStarIndices.value = floatAtlas(indices, indices.length / (atlasWidth * 4));
        renderer.initTexture(uniforms.lensedStarCells.value);
        renderer.initTexture(uniforms.lensedStarIndices.value);
      }
    },
    dispose() {
      previous = undefined;
      directions = undefined;
      uniforms.lensedStarDirections.value?.dispose();
      uniforms.lensedStarDirections.value = null;
      releaseIndex();
      colorTarget.dispose();
    },
  };
}

// RGBE stores radiance on core RGBA8 targets without a float-render extension.
export const encodeStarRadiance = /* glsl */ `
  vec4 encodeStarColor(vec3 color) {
    float peak = max(color.r, max(color.g, color.b));
    if (peak <= 0.0) return vec4(0.0);
    float e = clamp(ceil(log2(peak)), -126.0, 127.0);
    return vec4(color * exp2(-e), (e + 128.0) / 255.0);
  }
`;

// Decode shared-exponent samples before interpolation to preserve faint radiance.
export const samplePackedRadiance = /* glsl */ `
  vec3 decodePackedRadiance(vec4 encoded) {
    return encoded.rgb * exp2(round(encoded.a * 255.0) - 128.0);
  }

  vec3 samplePackedSky(sampler2D source, vec2 uv, bool wrapX, out float coverage) {
    ivec2 size = textureSize(source, 0);
    vec2 coordinate = uv * vec2(size) - 0.5;
    ivec2 base = ivec2(floor(coordinate));
    ivec2 a = clamp(base, ivec2(0), size - ivec2(1));
    ivec2 b = clamp(base + ivec2(1), ivec2(0), size - ivec2(1));
    if (wrapX) {
      a.x = (base.x + size.x) % size.x;
      b.x = (base.x + 1 + size.x) % size.x;
    }
    vec2 f = fract(coordinate);
    vec4 c00 = texelFetch(source, a, 0);
    vec4 c10 = texelFetch(source, ivec2(b.x, a.y), 0);
    vec4 c01 = texelFetch(source, ivec2(a.x, b.y), 0);
    vec4 c11 = texelFetch(source, b, 0);
    vec3 bottom = mix(decodePackedRadiance(c00), decodePackedRadiance(c10), f.x);
    vec3 top = mix(decodePackedRadiance(c01), decodePackedRadiance(c11), f.x);
    // RGBE reserves alpha=0 for black; coverage is a local occupancy
    // hint, NOT HDR stellar coverage or an opacity.
    vec4 occupied = step(vec4(0.5 / 255.0), vec4(c00.a,c10.a,c01.a,c11.a));
    coverage = mix(mix(occupied.x,occupied.y,f.x),mix(occupied.z,occupied.w,f.x),f.y);
    return mix(bottom, top, f.y);
  }

  vec3 samplePackedSky(sampler2D source, vec2 uv, bool wrapX) {
    float ignored;
    return samplePackedSky(source, uv, wrapX, ignored);
  }
`;

export const sampleLensedStars = /* glsl */ `
  uniform highp sampler2D lensedStarDirections;
  uniform highp sampler2D lensedStarColors;
  uniform highp sampler2D lensedStarCells;
  uniform highp sampler2D lensedStarIndices;
  uniform float lensedStarFocal;
  uniform float lensedStarMinSize;

  ivec2 starAtlasCell(int index) { return ivec2(index % ${atlasWidth}, index / ${atlasWidth}); }
  int starCell(vec3 d) {
    vec3 a = abs(d);
    int face;
    vec2 p;
    if (a.x >= a.y && a.x >= a.z) {
      face = d.x < 0.0 ? 1 : 0; p = d.yz / a.x;
    } else if (a.y >= a.z) {
      face = d.y < 0.0 ? 3 : 2; p = d.xz / a.y;
    } else {
      face = d.z < 0.0 ? 5 : 4; p = d.xy / a.z;
    }
    ivec2 cell = ivec2(clamp(floor((p + 1.0) * ${(grid / 2).toFixed(1)}), 0.0, ${(grid - 1).toFixed(1)}));
    return (face * ${grid} + cell.y) * ${grid} + cell.x;
  }

  vec3 lensedStarLight(vec3 direction) {
    vec2 range = texelFetch(lensedStarCells, starAtlasCell(starCell(direction)), 0).rg;
    int start = int(range.x), end = start + int(range.y);
    vec3 light = vec3(0.0);
    // One packed index fetch per four candidates, with exact support
    // rejection before the square root and radiance lookup.
    float diameterScale = 0.5 / lensedStarFocal;
    for (int block = start / 4; block < (end + 3) / 4; block++) {
      vec4 indices = texelFetch(lensedStarIndices, starAtlasCell(block), 0);
      for (int lane = 0; lane < 4; lane++) {
        int cursor = block * 4 + lane;
        if (cursor < start || cursor >= end) continue;
        ivec2 cell = starAtlasCell(int(indices[lane]));
        vec4 star = texelFetch(lensedStarDirections, cell, 0);
        vec3 delta = direction - star.xyz;
        float distanceSquared = dot(delta, delta);
        float support = diameterScale * max(star.w, lensedStarMinSize);
        if (distanceSquared >= support * support) continue;
        float radius = sqrt(distanceSquared) / support;
        vec4 encoded = texelFetch(lensedStarColors, cell, 0);
        vec3 color = encoded.rgb * exp2(round(encoded.a * 255.0) - 128.0);
        light += color * (1.0 - smoothstep(0.18, 1.0, radius));
      }
    }
    return light;
  }
`;
