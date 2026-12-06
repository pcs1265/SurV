import { DataTexture, FloatType, LinearFilter, NearestFilter, RGFormat, RedFormat, WebGLRenderer } from 'three';
import { criticalImpact } from './black-hole';

const columnsPerBranch = 384;
const columns = 2 * columnsPerBranch;
const rows = 512;
const angleStep = .025;
const minImpact = .25;
const maxImpact = 24;
const criticalGap = .04;

// A Schwarzschild ray in its orbital plane depends only on impact and angle.
// Integrate once from infinity (u = 0, du/dphi = 1/b), then shift the angular
// origin to the actual observer. Separate captured and escaping branches to
// avoid interpolating across the critical impact parameter.
function acceleration(u: number) {
  return 1.5 * u * u - u;
}

function impactAt(column: number) {
  const x = (column % columnsPerBranch) / (columnsPerBranch - 1);
  return column >= columnsPerBranch
    ? criticalImpact + criticalGap + (maxImpact - criticalImpact - criticalGap) * x * x
    : criticalImpact - criticalGap - (criticalImpact - criticalGap - minImpact) * (1 - x) ** 2;
}

function trajectoryData() {
  const data = new Float32Array(columns * rows * 2);
  const exits = new Float32Array(columns);
  const h = angleStep, h2 = h * h;
  for (let column = 0; column < columns; column++) {
    let u = 0, velocity = 1 / impactAt(column);
    let exit = -1, finished = false;
    for (let row = 0; row < rows; row++) {
      const index = (row * columns + column) * 2;
      data[index] = u;
      data[index + 1] = velocity;
      if (finished || row === rows - 1) continue;
      const first = acceleration(u);
      const middle = acceleration(u + .5 * h * velocity + .125 * h2 * first);
      const last = acceleration(u + h * velocity + .5 * h2 * middle);
      const nextU = u + h * velocity + h2 * (first + 2 * middle) / 6;
      const nextVelocity = velocity + h * (first + 4 * middle + last) / 6;
      if (row > 0 && nextU <= 0) {
        exit = h * (row + u / (u - nextU));
        u = 0;
        finished = true;
      } else if (nextU >= 1) {
        u = 1;
        finished = true;
      } else {
        u = nextU;
      }
      velocity = nextVelocity;
    }
    // Exit angle is constant along the trajectory. Store it just once.
    // Negative means capture, not escape.
    exits[column] = exit;
  }
  return { data, exits };
}

export function createBlackHoleOrbitTable(renderer: WebGLRenderer) {
  if (renderer.capabilities.maxTextureSize < Math.max(columns, rows)) return;
  const linear = renderer.extensions.has('OES_texture_float_linear');
  const { data, exits } = trajectoryData();
  const texture = new DataTexture(data, columns, rows, RGFormat, FloatType);
  const exitTexture = new DataTexture(exits, columns, 1, RedFormat, FloatType);
  for (const table of [texture, exitTexture]) {
    table.minFilter = table.magFilter = linear ? LinearFilter : NearestFilter;
    table.generateMipmaps = false;
    table.needsUpdate = true;
  }
  return { texture, exitTexture, linear, dispose() { texture.dispose(); exitTexture.dispose(); } };
}

export const blackHoleOrbitLookup = /* glsl */ `
  uniform highp sampler2D orbitTable;
  uniform highp sampler2D orbitExitTable;
  uniform bool orbitTableReady;
  uniform bool orbitTableLinear;
  const float orbitMinImpact = ${minImpact.toFixed(2)};
  const float orbitMaxImpact = ${maxImpact.toFixed(1)};
  const float orbitCriticalGap = ${criticalGap.toFixed(2)};
  const float orbitAngleStep = ${angleStep.toFixed(3)};
  const vec2 orbitTableSize = vec2(${columns}.0, ${rows}.0);

  float orbitColumn(float impact, float critical) {
    float last = ${columnsPerBranch - 1}.0;
    if (impact > critical) {
      float t = sqrt(clamp((impact - critical - orbitCriticalGap)
        / (orbitMaxImpact - critical - orbitCriticalGap), 0.0, 1.0));
      return ${columnsPerBranch}.0 + t * last;
    }
    float t = 1.0 - sqrt(clamp((critical - orbitCriticalGap - impact)
      / (critical - orbitCriticalGap - orbitMinImpact), 0.0, 1.0));
    return t * last;
  }

  float orbitExit(float column) {
    float x = clamp(column, 0.0, orbitTableSize.x - 1.0);
    if (orbitTableLinear) return texture2D(orbitExitTable, vec2((x + 0.5) / orbitTableSize.x, 0.5)).r;
    int lo = int(floor(x)), hi = min(lo + 1, int(orbitTableSize.x) - 1);
    return mix(texelFetch(orbitExitTable, ivec2(lo, 0), 0).r,
      texelFetch(orbitExitTable, ivec2(hi, 0), 0).r, fract(x));
  }

  vec2 orbitSample(float column, float angle) {
    vec2 cell = clamp(vec2(column, angle / orbitAngleStep), vec2(0.0), orbitTableSize - 1.0);
    if (orbitTableLinear) {
      return texture2D(orbitTable, (cell + 0.5) / orbitTableSize).rg;
    }
    // WebGL2 supports float textures even without float linear filtering.
    ivec2 lo = ivec2(floor(cell));
    ivec2 hi = min(lo + ivec2(1), ivec2(orbitTableSize) - ivec2(1));
    vec2 t = fract(cell);
    vec2 a = mix(texelFetch(orbitTable, lo, 0).rg, texelFetch(orbitTable, ivec2(hi.x, lo.y), 0).rg, t.x);
    vec2 b = mix(texelFetch(orbitTable, ivec2(lo.x, hi.y), 0).rg, texelFetch(orbitTable, hi, 0).rg, t.x);
    return mix(a, b, t.y);
  }

  float orbitAngleIntegrand(float x, float impact) {
    return inversesqrt(max(1e-6, 1.0 - x * x + x * x * x / impact));
  }

  // Four-point Gauss-Legendre quadrature over x = b*u, from infinity
  // to the observer. This is smooth for the restricted incoming-ray range.
  float orbitObserverAngle(float impact, float u) {
    float x = impact * u;
    return x * (
      0.17392742 * (orbitAngleIntegrand(x * 0.06943184, impact) + orbitAngleIntegrand(x * 0.93056816, impact))
      + 0.32607258 * (orbitAngleIntegrand(x * 0.33000948, impact) + orbitAngleIntegrand(x * 0.66999052, impact)));
  }

  // An orbit from infinity also describes its time reverse. Locate the
  // observer on the monotonic incoming half of the tabulated trajectory.
  // The outward ray then traverses that same half in the opposite direction.
  bool locateOrbitObserver(float column, float u, float velocity, float tableExit, out float observerAngle) {
    float lo = 0.0;
    float hi = tableExit >= 0.0 ? 0.5 * tableExit : (orbitTableSize.y - 1.0) * orbitAngleStep;
    float lowerU = 0.0;
    float upperU = orbitSample(column, hi).x;
    if (upperU < u) return false;
    for (int i = 0; i < 10; i++) {
      float mid = 0.5 * (lo + hi);
      float midU = orbitSample(column, mid).x;
      if (midU < u) {
        lo = mid;
        lowerU = midU;
      } else {
        hi = mid;
        upperU = midU;
      }
    }
    observerAngle = mix(lo, hi, clamp((u - lowerU) / max(1e-8, upperU - lowerU), 0.0, 1.0));
    vec2 state = orbitSample(column, observerAngle);
    // Reject ill-conditioned turning points and interpolation errors. The
    // original RKN solver remains the reference for these rays.
    return abs(state.x - u) <= 0.0002
      && abs(state.y - abs(velocity)) <= max(0.00025, abs(velocity) * 0.005);
  }

  bool hasOrbitColumn(float impact, float critical) {
    return orbitTableReady && impact >= orbitMinImpact && impact <= orbitMaxImpact
      && abs(impact - critical) >= orbitCriticalGap;
  }
`;
