import { opticalColumnWasm } from './surface-wasm';
import { DataTexture, DataUtils, HalfFloatType, LinearFilter, RGBAFormat, type Vector2, type Vector3 } from 'three';
import { atmosphereLayerThickness, type PlanetAppearance } from './space-scene';

// Three impact branches and three depth intervals resolve the tangent, the
// surface, and the dense deck without choosing a different integrator.
// Both atlas planes are ordinary filterable WebGL2 RGBA16F data textures.
const branchWidth = 192;
const depthRows = 128;
const width = 3 * branchWidth;
const planeHeight = 3 * depthRows;
const height = 2 * planeHeight;
// Keep extremely dense grazing cloud-deck columns within RGBA16F range.
const deckStorageScale = 1 / 64;

type ColumnProfile = {
  atmosphereRadius: { value: number };
  scaleHeights: { value: Vector3 };
  emissionLayer: { value: Vector2 };
  gasGiant: { value: boolean };
};

function profileKey(profile: ColumnProfile) {
  return JSON.stringify([profile.atmosphereRadius.value, profile.scaleHeights.value.toArray(),
    profile.emissionLayer.value.toArray(), profile.gasGiant.value]);
}

export function appearanceColumnKey(appearance: PlanetAppearance) {
  const atmosphere = appearance.atmosphere;
  const giant = appearance.terrain === 'gas';
  const radius = Math.max(1 + (atmosphere?.height ?? 0), 1,
    ...(atmosphere?.layers ?? []).map(layer => 1 + layer.altitude + atmosphereLayerThickness(layer)));
  return JSON.stringify([radius, [atmosphere?.molecules.scaleHeight ?? 1, atmosphere?.aerosols.scaleHeight ?? 1,
    atmosphere?.absorption?.scaleHeight ?? 1], [atmosphere?.airglow?.altitude ?? 0, atmosphere?.airglow?.width ?? 1], giant]);
}

export function createAtmosphereColumnData(key: string, start=0,end=width) {
  if(!Number.isInteger(start)||!Number.isInteger(end)||start<0||end>width||start>=end)throw new RangeError('Invalid optical column range');
  const stride=end-start;
  const [radius, heights, glow, giant] = JSON.parse(key) as [number, number[], number[], boolean];
  const accelerated = opticalColumnWasm(radius, heights, glow, giant,start,end);
  if (accelerated) return accelerated;
  const outerSquared = radius * radius;
  const scales = { x: heights[0], y: heights[1], z: heights[2] };
  const airglow = { x: glow[0], y: glow[1] };
  const hx = Math.max(1e-6, scales.x), hy = Math.max(1e-6, scales.y), hz = Math.max(1e-6, scales.z);
  const hw = Math.max(1e-6, airglow.y);
  const innerRadius = Math.max(.5, 1 - 5 * hx);
  const innerSquared = innerRadius * innerRadius;
  const cuts = [0, innerSquared, 1, outerSquared];
  const data = new Uint16Array(stride * height * 4);
  const cumulative = new Float64Array(5);
  const normalized = new Float64Array(5);

  // Integrate in increasing column order using two-point Gauss-Legendre
  // quadrature on every cell. These profiles depend only on the radius.
  function accumulate(b2: number, z: number, weight: number, out: Float64Array) {
    const r = Math.sqrt(Math.max(0, b2 + z * z));
    // No observable ray traverses the opaque interior. Avoid integrating
    // unphysical dense material there and overflowing half-float columns.
    if (r < (giant ? innerRadius : 1)) return;
    const h = Math.max(0, r - 1);
    out[0] += weight * Math.exp(-h / hx) / hx;
    out[1] += weight * Math.exp(-h / hy) / hy;
    out[2] += weight * Math.exp(-h / hz) / hz;
    if (giant) out[3] += weight * Math.exp(Math.max(-20, Math.min(5, (1 - r) / hx))) / hx;
    const altitude = (r - 1 - airglow.x) / hw;
    out[4] += weight * Math.exp(-altitude * altitude) / hw;
  }

  for (let x = start; x < end; x++) {
    const branch = Math.floor(x / branchWidth);
    const t = (x % branchWidth) / (branchWidth - 1);
    const b2 = cuts[branch] + (cuts[branch + 1] - cuts[branch]) * (branch === 2 ? t * t : 1 - (1 - t) ** 2);
    const bounds = [0, Math.sqrt(Math.max(0, innerSquared - b2)), Math.sqrt(Math.max(0, 1 - b2)),
      Math.sqrt(Math.max(0, outerSquared - b2))];
    const outer = bounds[3];
    let previous = outer;
    cumulative.fill(0);

    for (let y = planeHeight - 1; y >= 0; y--) {
      const interval = Math.floor(y / depthRows);
      const f = (y % depthRows) / (depthRows - 1);
      const u = interval === 2 ? f * f : f;
      const z = bounds[interval] + (bounds[interval + 1] - bounds[interval]) * u;
      const span = Math.max(0, previous - z);
      if (span > 0) {
        const midpoint = (previous + z) * .5;
        const offset = span * .2886751345948129;
        accumulate(b2, midpoint - offset, span * .5, cumulative);
        accumulate(b2, midpoint + offset, span * .5, cumulative);
      }
      previous = z;

      // Divide by the half-ray length before interpolation. At the outer
      // tangent the normalized column has a finite density-times-length limit.
      // This removes the interpolation singularity at a vanishing chord.
      if (outer > 1e-10) {
        for (let c = 0; c < 5; c++) normalized[c] = cumulative[c] / outer;
      } else {
        normalized.fill(0);
        accumulate(b2, 0, 1 - (interval === 2 ? u : 0), normalized);
      }

      normalized[3] *= deckStorageScale;
      const a = (y * stride + x-start) * 4;
      const b = ((y + planeHeight) * stride + x-start) * 4;
      for (let c = 0; c < 4; c++) data[a + c] = DataUtils.toHalfFloat(normalized[c]);
      // Preserve the low bits where cancellation matters most: molecular,
      // deck and narrow emission columns. The other two remain normalized.
      data[b] = DataUtils.toHalfFloat(normalized[0] - DataUtils.fromHalfFloat(data[a]));
      data[b + 1] = DataUtils.toHalfFloat(normalized[3] - DataUtils.fromHalfFloat(data[a + 3]));
      data[b + 2] = DataUtils.toHalfFloat(normalized[4]);
      data[b + 3] = DataUtils.toHalfFloat(normalized[4] - DataUtils.fromHalfFloat(data[b + 2]));
    }
  }
  return data;
}

function createColumnTexture(data: Uint16Array) {
  const texture = new DataTexture(data, width, height, RGBAFormat, HalfFloatType);
  texture.minFilter = texture.magFilter = LinearFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

// Share radial profiles across procedural planets, independent of their
// surface maps, illumination, camera, and optical coefficient magnitudes.
export function createAtmosphereColumnTables(load: (key: string, signal?: AbortSignal) => Promise<Uint16Array>) {
  const entries = new Map<string, { ready: Promise<DataTexture>; texture?: DataTexture; users: number; controller: AbortController }>();
  return {
    key: profileKey,
    acquire(profile: ColumnProfile) {
      const key = profileKey(profile);
      let entry = entries.get(key);
      if (!entry) {
        const created = { users: 0, controller: new AbortController() } as { ready: Promise<DataTexture>; texture?: DataTexture; users: number; controller: AbortController };
        created.ready = load(key,created.controller.signal).then(data => {
          const texture = createColumnTexture(data);
          created.texture = texture;
          if (entries.get(key) !== created) texture.dispose();
          return texture;
        });
        entries.set(key, created);
        entry = created;
      }
      entry.users++;
      const acquired = entry;
      let released = false;
      return {
        ready: acquired.ready,
        release() {
          if (released) return;
          released = true;
          if (entries.get(key) !== acquired) return;
          if (--acquired.users === 0) {
            acquired.controller.abort();
            acquired.texture?.dispose();
            entries.delete(key);
          }
        },
      };
    },
    dispose() {
      for (const entry of entries.values()) { entry.controller.abort(); entry.texture?.dispose(); }
      entries.clear();
    },
  };
}

export const atmosphereColumnLookup = /* glsl */ `
  uniform highp sampler2D viewColumnMap;
  const vec2 viewColumnSize = vec2(${width}.0, ${height}.0);
  const float viewColumnBranch = ${branchWidth}.0;
  const float viewColumnRows = ${depthRows}.0;
  const float viewColumnPlane = ${planeHeight}.0;


  struct AtmosphereColumn {
    vec4 optical;
    float airglow;
  };

  // x is the atlas coordinate, y/z are the internal radial boundaries,
  // w is the physical half-chord length restored after interpolation.
  vec4 viewColumnRay(float b2) {
    float outer2 = atmosphereRadius * atmosphereRadius;
    float inner = max(0.5, 1.0 - 5.0 * max(1e-6, scaleHeights.x));
    float viewColumnInnerSquared = inner * inner;
    float branch, t;
    if (b2 < viewColumnInnerSquared) {
      branch = 0.0;
      t = 1.0 - sqrt(clamp(1.0 - b2 / viewColumnInnerSquared, 0.0, 1.0));
    } else if (b2 < 1.0) {
      branch = viewColumnBranch;
      t = 1.0 - sqrt(clamp((1.0 - b2) / (1.0 - viewColumnInnerSquared), 0.0, 1.0));
    } else {
      branch = 2.0 * viewColumnBranch;
      t = sqrt(clamp((b2 - 1.0) / max(1e-8, outer2 - 1.0), 0.0, 1.0));
    }
    vec3 bounds = sqrt(max(vec3(0.0), vec3(viewColumnInnerSquared, 1.0, outer2) - b2));
    return vec4((branch + t * (viewColumnBranch - 1.0) + 0.5) / viewColumnSize.x, bounds);
  }

  AtmosphereColumn viewColumnAt(vec4 ray, float depth) {
    float z = abs(depth);
    float y;
    if (z >= ray.z) {
      float u = clamp((z - ray.z) / max(1e-8, ray.w - ray.z), 0.0, 1.0);
      y = 2.0 * viewColumnRows + sqrt(u) * (viewColumnRows - 1.0);
    } else if (z >= ray.y) {
      float u = clamp((z - ray.y) / max(1e-8, ray.z - ray.y), 0.0, 1.0);
      y = viewColumnRows + u * (viewColumnRows - 1.0);
    } else {
      y = clamp(z / max(1e-8, ray.y), 0.0, 1.0) * (viewColumnRows - 1.0);
    }
    vec2 uv = vec2(ray.x, (y + 0.5) / viewColumnSize.y);
    vec4 optical = textureLod(viewColumnMap, uv, 0.0);
    vec4 extra = textureLod(viewColumnMap, uv + vec2(0.0, viewColumnPlane / viewColumnSize.y), 0.0);
    optical.x += extra.x;
    optical.w = gasGiant ? (optical.w + extra.y) * ${1 / deckStorageScale}.0 : 0.0;
    return AtmosphereColumn(optical, extra.z + extra.w);
  }
`;
