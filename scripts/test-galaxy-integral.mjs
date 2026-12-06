// Node.js >= 22.13: node scripts/test-galaxy-integral.mjs
// CPU approximation of the shader, not a replacement for GPU image tests.
// Compare coarse and fine quadrature on the SAME reconstructed density field.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const source = name => readFileSync(new URL('../src/' + name, import.meta.url), 'utf8');
const plain = text => stripTypeScriptTypes(text).replace(/^import .*;\s*$/gm, '').replace(/^export /gm, '');
const catalogue = source('galactic-catalog.ts');
const fields = new Function([
  plain(source('spherical-noise.ts')),
  plain(source('galaxy-arms.ts')),
  plain(catalogue.slice(catalogue.indexOf('export const formationRegions'))),
  'const measuredStars = []; const orionSystem = { position: armPosition(1, .45, -.3, 55) };',
  plain(source('galactic-structure.ts')),
  'return { spiralDensityMap, armPosition, formationDensity };',
].join('\n'))();
const { spiralDensityMap, armPosition, formationDensity } = fields;
const raw = spiralDensityMap(true), byte = spiralDensityMap();
const formation = formationDensity(true), formationByte = formationDensity();
assert.equal(raw.length, 1024 * 1024 * 4);
assert.equal(formation.length, 128 * 32 * 128);
let restoredArm = 0, restoredFormation = 0;
for (let i = 0; i < raw.length; i++) {
  assert.ok(Math.abs(raw[i] - byte[i] / 255) <= .5 / 255 + 1e-7);
  if (raw[i] >= 2 ** -24 && byte[i] === 0) restoredArm++;
}
for (let i = 0; i < formation.length; i++) {
  assert.ok(Math.abs(formation[i] - formationByte[i] / 255) <= .5 / 255 + 1e-7);
  if (formation[i] >= 2 ** -24 && formationByte[i] === 0) restoredFormation++;
}
assert.ok(restoredArm > 100000 && restoredFormation > 1000);

const mips = [{ n: 1024, data: raw }];
for (let n = 512; n >= 1; n /= 2) {
  const parent = mips.at(-1), data = new Float32Array(n * n * 4);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) for (let c = 0; c < 4; c++) {
    const i = 4 * (2 * x + 2 * y * parent.n) + c;
    data[4 * (x + y * n) + c] = .25 * (parent.data[i] + parent.data[i + 4]
      + parent.data[i + 4 * parent.n] + parent.data[i + 4 * parent.n + 4]);
  }
  mips.push({ n, data });
}
const mix = (a, b, t) => a + (b - a) * t;
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const fract = x => x - Math.floor(x);
const densityTables = new Function(plain(source('galaxy-density-lut.ts')) +
  '\nreturn { radialLutSize, radialLutRadius, barLutWidth, barLutHeight, barLutExtent, radialDensityLut, barLaneLut, radialFactors, barLaneDensity, bulgeLutSize, bulgeLutExtent, bulgeDensity, bulgeDensityLut };')();
// Positive half-float truncation bounds the storage error (round-to-nearest
// implementations have smaller per-texel error).
const half = x => {
  if (x === 0) return 0;
  const step = 2 ** Math.max(-24, Math.floor(Math.log2(x)) - 10);
  return Math.floor(x / step) * step;
};
const radialTable = Float32Array.from(densityTables.radialDensityLut(), half);
const barTable = Float32Array.from(densityTables.barLaneLut(), half);
const { radialLutSize, radialLutRadius, barLutWidth, barLutHeight, barLutExtent } = densityTables;
const { bulgeLutSize, bulgeLutExtent } = densityTables;
const bulgeTable = Float32Array.from(densityTables.bulgeDensityLut(), x => Math.sign(x) * half(Math.abs(x)));
function sampleBulge(x, z, y) {
  const [w,h,d] = bulgeLutSize;
  const p = [x,z,y].map((v,i)=>clamp(Math.sqrt(Math.abs(v)/bulgeLutExtent[i]),0,1)*(bulgeLutSize[i]-1));
  const a=p.map(Math.floor), b=a.map((v,i)=>Math.min(v+1,bulgeLutSize[i]-1)), f=p.map((v,i)=>v-a[i]);
  const read=(i,j,k)=>bulgeTable[i+w*(j+h*k)];
  const row=(j,k)=>mix(read(a[0],j,k),read(b[0],j,k),f[0]);
  return 2**mix(mix(row(a[1],a[2]),row(b[1],a[2]),f[1]),
    mix(row(a[1],b[2]),row(b[1],b[2]),f[1]),f[2]);
}
let bulgeSeed=629;
const bulgeRandom=()=>{bulgeSeed=(Math.imul(bulgeSeed,1664525)+1013904223)>>>0;return bulgeSeed/4294967296};
let bulgeMaxRelative=0,bulgeBrightRelative=0,bulgeMaxAbsolute=0;
for(let i=0;i<200000;i++){
  const p=bulgeLutExtent.map(v=>v*bulgeRandom()**(i%3+1)*(bulgeRandom()<.5?-1:1));
  const expected=densityTables.bulgeDensity(...p),actual=sampleBulge(...p);
  const relative=Math.abs(actual/expected-1);
  bulgeMaxRelative=Math.max(bulgeMaxRelative,relative);
  if(expected>.001)bulgeBrightRelative=Math.max(bulgeBrightRelative,relative);
  bulgeMaxAbsolute=Math.max(bulgeMaxAbsolute,Math.abs(actual-expected));
}
assert.ok(bulgeMaxRelative<.025&&bulgeBrightRelative<.012&&bulgeMaxAbsolute<.1);
function sampleRadial(r) {
  const u = clamp(r / radialLutRadius, 0, 1) * (radialLutSize - 1);
  const i = Math.floor(u), j = Math.min(radialLutSize - 1, i + 1);
  return [0, 1, 2, 3].map(k => mix(radialTable[4*i+k], radialTable[4*j+k], u-i));
}
function sampleBar(x, y) {
  if (Math.abs(x) > barLutExtent[0] || Math.abs(y) > barLutExtent[1]) return 0;
  const u = (.5 + .5*x/barLutExtent[0])*(barLutWidth-1);
  const v = (.5 + .5*y/barLutExtent[1])*(barLutHeight-1);
  const i = Math.floor(u), j = Math.floor(v);
  const ni = Math.min(i+1,barLutWidth-1), nj = Math.min(j+1,barLutHeight-1);
  return mix(mix(barTable[i+j*barLutWidth],barTable[ni+j*barLutWidth],u-i),
    mix(barTable[i+nj*barLutWidth],barTable[ni+nj*barLutWidth],u-i),v-j);
}
let radialLutError = 0, laneLutError = 0;
for (let i=0;i<=20000;i++) {
  const r = i * radialLutRadius / 20000;
  const expected = densityTables.radialFactors(r);
  const actual = sampleRadial(r);
  for(let k=0;k<4;k++) radialLutError = Math.max(radialLutError, Math.abs(actual[k]/expected[k]-1));
}
for(let i=0;i<=960;i++) for(let j=0;j<=280;j++){
  const x=50*i-24000, y=25*j-3500;
  laneLutError=Math.max(laneLutError,Math.abs(sampleBar(x,y)-densityTables.barLaneDensity(x,y)));
}
assert.ok(radialLutError < .0011);
assert.ok(laneLutError < .009);
function sampleLevel(x, z, level) {
  const { n, data } = mips[level];
  const px = clamp((x / 140000 + .5) * n - .5, 0, n - 1), pz = clamp((z / 140000 + .5) * n - .5, 0, n - 1);
  const ix = Math.floor(px), iz = Math.floor(pz), jx = Math.min(n - 1, ix + 1), jz = Math.min(n - 1, iz + 1);
  return [0, 1, 2, 3].map(c => mix(
    mix(data[4 * (ix + iz * n) + c], data[4 * (jx + iz * n) + c], px - ix),
    mix(data[4 * (ix + jz * n) + c], data[4 * (jx + jz * n) + c], px - ix), pz - iz));
}
function texture(x, z, level) {
  level = clamp(level, 0, 10);
  const k = Math.floor(level), a = sampleLevel(x, z, k), b = sampleLevel(x, z, Math.min(k + 1, 10));
  return a.map((v, i) => mix(v, b[i], level - k));
}
function tracer(x, y, z) {
  if (Math.abs(x) > 50000 || Math.abs(y) > 3200 || Math.abs(z) > 50000) return 0;
  const px = clamp((x / 100000 + .5) * 128 - .5, 0, 127);
  const py = clamp((y / 6400 + .5) * 32 - .5, 0, 31);
  const pz = clamp((z / 100000 + .5) * 128 - .5, 0, 127);
  const ix = Math.floor(px), iy = Math.floor(py), iz = Math.floor(pz);
  const jx = Math.min(ix + 1, 127), jy = Math.min(iy + 1, 31), jz = Math.min(iz + 1, 127);
  const read = (a, b, c) => formation[a + 128 * (b + 32 * c)];
  const row = (b, c) => mix(read(ix, b, c), read(jx, b, c), px - ix);
  return mix(mix(row(iy, iz), row(jy, iz), py - iy), mix(row(iy, jz), row(jy, jz), py - iy), pz - iz);
}
function cloud(p) {
  const cell = p.map(Math.floor), f = p.map(x => smooth(0, 1, fract(x)));
  const key = cell[0] + 73 * cell[1] + 137 * cell[2];
  const hash = x => { let s = fract(x * .1031); s *= s + 33.33; return fract(s * (s + s)); };
  const r = x => mix(hash(key + x), hash(key + x + 137), f[2]);
  return mix(mix(r(0), r(1), f[0]), mix(r(73), r(74), f[0]), f[1]);
}
function filtered(p, foot, freq) {
  const w = Math.hypot(...foot.map((v, i) => v * freq[i]));
  return w >= 1.5 ? .5 : mix(cloud(p.map((v, i) => v * freq[i])), .5, smooth(.5, 1.5, w));
}
const noiseFrequencies = [[.00043, .0018, .00043], [.0016, .004, .0016], [.0054, .011, .0054]];
function rayNoiseWidths(ray, band) {
  return noiseFrequencies.map(freq => ray.reduce((sum, value, i) => sum + (2 * band * value * freq[i]) ** 2, 0));
}
function filteredHoisted(p, pixel, freq, longitudinalSquared) {
  const squared = longitudinalSquared + pixel * pixel * freq.reduce((sum, v) => sum + v * v, 0);
  if (squared >= 2.25) return .5;
  return mix(cloud(p.map((v, i) => v * freq[i])), .5, smooth(.5, 1.5, Math.sqrt(squared)));
}
function meanTransmission(tau, through) {
  if (tau < 1e-12) return 1;
  const absorbed = tau < .01 ? tau * (1 - tau * (.5 - tau / 6)) : 1 - through;
  return absorbed / tau;
}

// Exercise the original and factored footprint on arbitrary directions,
// including almost-zero and non-unit directions in the point shader.
let maxFilterDifference = 0;
for (let i = 0; i <= 500; i++) {
  const y = -1 + 2 * i / 500, az = i * 2.399963229728653;
  const base = [Math.sqrt(1 - y * y) * Math.cos(az), y, Math.sqrt(1 - y * y) * Math.sin(az)];
  for (const scale of [0, 1e-5, .1, .5, .999, 1, 1.5]) {
    const ray = base.map(v => v * scale);
    const band = mix(1000, 300, smooth(.12, .70, Math.abs(ray[1])));
    const widths = rayNoiseWidths(ray, band);
    const p = [20000 * Math.sin(az), 3000 * y, 27000 * Math.cos(az)];
    for (const pixel of [0, 1, 150, 500, 3000, 10000]) {
      const foot = ray.map(v => Math.hypot(2 * band * v, pixel));
      for (let n = 0; n < noiseFrequencies.length; n++) {
        const f = noiseFrequencies[n];
        const difference = Math.abs(filtered(p, foot, f) - filteredHoisted(p, pixel, f, widths[n]));
        maxFilterDifference = Math.max(maxFilterDifference, difference);
        assert.ok(difference < 1e-12);
      }
    }
  }
}
let maxMeanDifference = 0;
for (let i = 0; i <= 1000; i++) {
  const tau = 10 ** (-15 + 18 * i / 1000);
  const reference = tau < 1e-12 ? 1 : -Math.expm1(-tau) / tau;
  const difference = Math.abs(meanTransmission(tau, Math.exp(-tau)) - reference);
  maxMeanDifference = Math.max(maxMeanDifference, difference);
  assert.ok(difference < 5e-8);
}

// Conservative ray rejection must not alter any contributing quadrature cell.
function missesRadialSupport(observer, ray, near, far, radius) {
  const speedSquared = ray[0] ** 2 + ray[2] ** 2;
  const closest = speedSquared > 0
    ? clamp(-(observer[0] * ray[0] + observer[2] * ray[2]) / speedSquared, near, far) : near;
  const guard = 2 + 1e-5 * Math.max(Math.abs(observer[0]), Math.abs(observer[2]),
    Math.max(Math.abs(ray[0]), Math.abs(ray[2])) * Math.max(Math.abs(near), Math.abs(far)));
  return (observer[0] + ray[0] * closest) ** 2 + (observer[2] + ray[2] * closest) ** 2
    >= (radius + guard) ** 2;
}
function missesDustHeight(observer, ray, near, far) {
  const y0 = observer[1] + ray[1] * near, y1 = observer[1] + ray[1] * far;
  const outer = 11350 + 2 + 1e-5 * Math.max(Math.abs(observer[1]),
    Math.abs(ray[1]) * Math.max(Math.abs(near), Math.abs(far)));
  return Math.min(y0, y1) > outer || Math.max(y0, y1) < -outer;
}
let seed = 613;
const random = () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 4294967296;
};
let radialRejected = 0, heightRejected = 0;
for (let i = 0; i < 12000; i++) {
  const observer = [(random() - .5) * 160000, (random() - .5) * 40000, (random() - .5) * 160000];
  const y = 2 * random() - 1, az = random() * 2 * Math.PI;
  const ray = [Math.sqrt(1 - y * y) * Math.cos(az), y, Math.sqrt(1 - y * y) * Math.sin(az)];
  const near = random() * 20000, far = near + random() * 160000;
  const radial = missesRadialSupport(observer, ray, near, far, 69000);
  const vertical = missesDustHeight(observer, ray, near, far);
  if (radial) radialRejected++;
  if (vertical) heightRejected++;
  for (let j = 0; j < 96; j++) {
    const midpoint = near + (far - near) * (j + .5) / 96;
    const half = .5 * (far - near) / 96 * Math.abs(ray[1]);
    const point = observer.map((v, axis) => v + ray[axis] * midpoint);
    if (radial) assert.ok(Math.hypot(point[0], point[2]) >= 69000);
    if (vertical) assert.ok(Math.abs(point[1]) - half - 850 > 10500);
  }
}
assert.ok(radialRejected > 0 && heightRejected > 0);

function vertical(y, w, h) {
  y = Math.abs(y) / h; w /= h;
  if (w < 1e-5) return Math.exp(-y);
  return y >= w ? Math.exp(-(y - w)) * (-Math.expm1(-2 * w)) / (2 * w)
    : (-Math.expm1(-(w + y)) - Math.expm1(-(w - y))) / (2 * w);
}

const observer = armPosition(1, .45, -.3, 55);
const az0 = Math.atan2(-observer[2], -observer[0]);
function integrate(angle, az, steps, oldGrid = false, hoisted = false, lut = false, camera = observer, pixelAngle = .0025, rgb = false, bakedBulge = false, adaptive = false, work = undefined) {
  const ray = [Math.cos(angle) * Math.cos(az), Math.sin(angle), Math.cos(angle) * Math.sin(az)];
  const ext = [76000, 14500, 76000], p = camera.map((x, i) => x / ext[i]), v = ray.map((x, i) => x / ext[i]);
  const a = v.reduce((s, x) => s + x * x, 0), b = p.reduce((s, x, i) => s + x * v[i], 0);
  const determinant = b * b - a * (p.reduce((s, x) => s + x * x, 0) - 1);
  if (determinant <= 0) return rgb ? [0,0,0] : 0;
  const near = Math.max(0, (-b - Math.sqrt(determinant)) / a);
  const far = (-b + Math.sqrt(determinant)) / a;
  if (far <= near) return rgb ? [0,0,0] : 0;
  if (adaptive && steps === 64) steps = Math.min(64,32+32*Math.max((far-near)*Math.hypot(ray[0],ray[2])/30000,(far-near)/85000));
  const lo = Math.asinh((camera[1] + ray[1] * near) / 330), hi = Math.asinh((camera[1] + ray[1] * far) / 330);
  const slope = Math.abs(ray[1]), blend = smooth(oldGrid ? .006 : .00005, oldGrid ? .065 : .0002, slope);
  const planar = Math.max(.0001, Math.hypot(ray[0], ray[2]));
  const closest = -(camera[0] * ray[0] + camera[2] * ray[2]) / (planar * planar);
  const impact = Math.hypot(camera[0] + closest * ray[0], camera[2] + closest * ray[2]);
  const scale = Math.hypot(2400, impact) / planar;
  const clo = Math.asinh((near - closest) / scale), chi = Math.asinh((far - closest) / scale);
  const cb = .35 * (1 - smooth(.015, .13, slope)) * (1 - smooth(4000, 18000, impact));
  const band = mix(1000, 300, smooth(.12, .70, slope));
  const widths = hoisted ? rayNoiseWidths(ray, band) : undefined;
  let start = near, L = [0, 0, 0], T = [1, 1, 1];
  for (let i = 0; i < steps; i++) {
    if(work) work.cells++;
    const f = Math.min(1,(i + 1) / steps);
    let end = mix(near, far, f);
    if (f >= 1) end = far;
    else {
      if (blend > 0) end = mix(end, clamp((Math.sinh(mix(lo, hi, f)) * 330 - camera[1]) / ray[1], near, far), blend);
      if (!oldGrid && cb > 0) end = mix(end, clamp(closest + scale * Math.sinh(mix(clo, chi, f)), near, far), cb);
    }
    const ds = end - start, mid = (start + end) / 2;
    assert.ok(ds >= -1e-7 && Number.isFinite(ds));
    start = end;
    const point = camera.map((o, k) => o + ray[k] * mid), [x, y, z] = point, r = Math.hypot(x, z);
    if (r >= 70000 || ds <= 0) continue;
    const half = .5 * slope * ds, pixel = mid * pixelAngle;
    const level = Math.log2(Math.max(1, Math.hypot(pixel, band * planar) * 1024 / 140000));
    const [R, G, B, A] = texture(x, z, level);
    const [rd, ry, diffuse, inverseFlare] = lut ? sampleRadial(r) : densityTables.radialFactors(r);
    const flare = 1 / inverseFlare;
    const alt = y - 850 * smooth(31000, 66000, r) * z / Math.max(1, r), edge = 1 - smooth(61000, 69000, r);
    const V = (h, offset = 0) => vertical(alt + offset, half, h * flare) / flare;
    const bx = .22 * x + .9755 * z, by = -.9755 * x + .22 * z;
    const boxy = ((bx / 11800) ** 4 + (by / 2700) ** 4 + (y / 1600) ** 4) ** .25;
    const old = rd * A * (5.4 * V(920) + .48 * V(2900));
    const bulge = bakedBulge ? sampleBulge(bx, by, y) : 7.2 * Math.exp(-1.7 * boxy) + 15 * Math.exp(-1.35 * Math.hypot(x / 1900, y / 1150, z / 1900));
    const tr = tracer(x, y, z), foot = hoisted ? undefined : ray.map(v => Math.hypot(2 * band * v, pixel));
    const noise = n => hoisted
      ? filteredHoisted(point, pixel, noiseFrequencies[n], widths[n])
      : filtered(point, foot, noiseFrequencies[n]);
    const br = noise(0), cl = noise(1), fi = noise(2);
    const molecular = .35 + 1.3 * smooth(.25, .75, .48 * br + .34 * cl + .18 * fi);
    const young = edge * ry * (.085 * A + 15 * R + 5 * tr + 6 * B) * V(440);
    const ion = edge * ry * (57 * B + 4.5 * tr) * V(175);
    const lane = (by - 900 * Math.tanh(bx / 2300)) / 440;
    const bar = lut ? sampleBar(bx, by) : Math.exp(-lane * lane - (bx / 9300) ** 4);
    const dust = edge * (ry * (G * (38 + 92 * G) * molecular + 15 * bar + 1.7 * tr)
      + diffuse * (.65 + .70 * br)) * V(310, 85 * (cl - .5));
    for (let c = 0; c < 3; c++) {
      const tau = [1.45, 2.2, 3.25][c] * dust * ds / 48000;
      const emission = old * [.91, .76, .56][c] + bulge * [1.35, .95, .53][c]
        + young * [.46, .79, 1.58][c] + ion * [1.35, .23, .54][c]
        + ((.08 * old + .04 * bulge) * [.91, .76, .56][c] + .045 * young * [.55, .81, 1.25][c]) * (1 - Math.exp(-.2 * dust)) * .1;
      const through = Math.exp(-tau);
      const mean = hoisted ? meanTransmission(tau, through) : (tau > 1e-12 ? -Math.expm1(-tau) / tau : 1);
      L[c] += T[c] * emission * ds / 48000 * mean;
      T[c] *= through;
    }
  }
  return rgb ? L : L.reduce((s, x, i) => s + x * [.2126, .7152, .0722][i], 0);
}

const results = [];
let maxIntegratedRelativeDifference = 0, maxLutRelativeDifference = 0;
for (const az of [az0, az0 + Math.PI / 2, az0 + Math.PI]) {
  const old = [], current = [], performanceGrid = [];
  for (let i = -120; i <= 120; i++) {
    const angle = i * .1 * Math.PI / 180, fine = integrate(angle, az, 640);
    assert.ok(fine > 0 && Number.isFinite(fine));
    old.push(100 * (integrate(angle, az, 40, true) / fine - 1));
    const baseline = integrate(angle, az, 96);
    const optimized = integrate(angle, az, 96, false, true);
    const lutValue = integrate(angle, az, 96, false, true, true);
    maxLutRelativeDifference = Math.max(maxLutRelativeDifference, Math.abs(lutValue / optimized - 1));
    const difference = Math.abs(optimized / baseline - 1);
    maxIntegratedRelativeDifference = Math.max(maxIntegratedRelativeDifference, difference);
    assert.ok(difference < 1e-6);
    current.push(100 * (optimized / fine - 1));
    performanceGrid.push(100 * (integrate(angle, az, 64, false, true) / fine - 1));
  }
  const stats = errors => {
    const absolute = errors.map(Math.abs).sort((a, b) => a - b);
    return { p95: absolute[228], max: absolute.at(-1),
      jump: Math.max(...errors.slice(1).map((v, i) => Math.abs(v - errors[i]))) };
  };
  const before = stats(old), after = stats(current);
  assert.ok(after.p95 < .6 && after.max < 1 && after.jump < .8);
  assert.ok(after.p95 < before.p95 && after.max < before.max);
  const performance = stats(performanceGrid);
  assert.ok(performance.p95 < .6 && performance.max < 1 && performance.jump < .8);
  results.push({ before, after, performance });
}
// Additional exterior face-on, edge-on, central and zoomed camera rays.
let extraLutRays = 0;
for (const camera of [[0,120000,0],[0,5000,0],[0,1000,0],[0,0,0],
  [27000,55,0],[0,2000,120000],[60000,5000,0],[0,-30000,0]]) {
  for (const pixelAngle of [.0005,.0025,.008]) for(let j=0;j<96;j++) {
    const az=j*2.399963229728653;
    const angle=Math.asin(-1+2*(j+.5)/96);
    const baseline=integrate(angle,az,96,false,true,false,camera,pixelAngle);
    const approx=integrate(angle,az,96,false,true,true,camera,pixelAngle);
    if(baseline>1e-8) {
      maxLutRelativeDifference=Math.max(maxLutRelativeDifference,Math.abs(approx/baseline-1));
      extraLutRays++;
    } else assert.ok(Math.abs(approx-baseline)<1e-9);
  }
}
assert.ok(maxLutRelativeDifference < .004);
// Compare checkerboard reconstruction to full integration on patches
// of the actual CPU galaxy model, not just synthetic smooth fields.
const checkerResults = [];
for (const [camera, angle, az] of [
  [[0,120000,0],-1.35,.2], [[0,30000,0],-1.3,1.1],
  [[0,5000,0],-.4,.6], [[27000,55,0],.005,Math.PI],
  [[60000,5000,0],-.08,Math.PI], [[0,0,0],.02,1.5],
]) for (const spacing of [.0025,.008]) {
  const w=25,h=25, grid=[];
  for(let y=0;y<h;y++) for(let x=0;x<w;x++)
    grid.push(integrate(angle+(y-12)*spacing,az+(x-12)*spacing,64,false,true,true,camera,spacing,true,true,true));
  const peak=Math.max(1e-12,...grid.flat());
  let accepted=0, maximum=0, sum=0;
  for(let y=1;y<h-1;y++)for(let x=1;x<w-1;x++){
    if((x+y)%2===0)continue;
    const actual=grid[y*w+x], n=[grid[y*w+x-1],grid[y*w+x+1],grid[(y-1)*w+x],grid[(y+1)*w+x]];
    const high=actual.map((_,i)=>Math.max(...n.map(v=>v[i])));
    const low=actual.map((_,i)=>Math.min(...n.map(v=>v[i])));
    if(!high.every((v,i)=>v-low[i]<=.04*v+1e-12))continue;
    const error=Math.max(...actual.map((v,i)=>Math.abs(v-.25*n.reduce((s,a)=>s+a[i],0))))/peak;
    maximum=Math.max(maximum,error);sum+=error*error;accepted++;
  }
  checkerResults.push({camera,spacing,accepted,maximum,rms:Math.sqrt(sum/Math.max(1,accepted))});
}
assert.ok(checkerResults.every(r=>r.maximum<.02));

// Exterior translation: compare guarded reprojection to a fresh integral
// on the CPU density model. The comparison uses actual previous-grid
// neighbours rather than evaluating the reprojected direction directly.
const translationResults = [];
{
  const add=(a,b)=>a.map((v,i)=>v+b[i]), sub=(a,b)=>a.map((v,i)=>v-b[i]), mul=(a,s)=>a.map(v=>v*s);
  const length=a=>Math.hypot(...a), dot=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0), norm=a=>mul(a,1/length(a));
  const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
  function interval(o,d){
    const ext=[76000,14500,76000],p=o.map((v,i)=>v/ext[i]),v=d.map((x,i)=>x/ext[i]);
    const a=dot(v,v),b=dot(p,v),disc=b*b-a*(dot(p,p)-1);
    if(disc<=0)return [0,0];
    const lo=Math.max(0,(-b-Math.sqrt(disc))/a),hi=Math.min(850000,(-b+Math.sqrt(disc))/a);
    return [lo,Math.max(lo,hi)];
  }
  function view(position,aim,w,h){
    const forward=norm(sub(aim,position)),right=norm(cross(forward,[0,0,-1])),up=cross(right,forward);
    const sy=1/Math.tan(Math.PI*24/180),sx=sy*h/w;
    function ray(x,y){return norm(add(add(forward,mul(right,(2*(x+.5)/w-1)/sx)),mul(up,(2*(y+.5)/h-1)/sy)));}
    function project(d){const z=dot(d,forward);if(z<=0)return;return [(sx*dot(d,right)/z+1)*w/2-.5,(sy*dot(d,up)/z+1)*h/2-.5];}
    function angle(x,y){const d=ray(x,y);return Math.max(length(sub(ray(x+(Math.floor(x)%2?-1:1),y),d)),length(sub(ray(x,y+(Math.floor(y)%2?-1:1)),d)));}
    function integrateAt(x,y){const d=ray(x,y);return integrate(Math.asin(d[1]),Math.atan2(d[2],d[0]),64,false,true,true,position,angle(x,y),true,true,true);}
    return {position,ray,project,angle,integrateAt,w,h};
  }
  function translationGuard(before,after,d,pa){
    const delta=sub(after.position,before.position),span=interval(after.position,d);
    if(span[0]<=0||span[1]<=span[0]||span[1]>=849999||length(delta)>.015*span[0]||Math.abs(d[1])<.2)return;
    const a=add(delta,mul(d,span[0])),b=add(delta,mul(d,span[1])),old=norm(add(norm(a),norm(b)));
    if(Math.max(length(sub(norm(a),old)),length(sub(norm(b),old)))>.15*pa||Math.abs(old[1])<.2)return;
    const prev=interval(before.position,old);
    if(prev[0]<=0||prev[1]<=prev[0]||prev[1]>=849999||Math.abs((prev[1]-prev[0])/(span[1]-span[0])-1)>.005)return;
    const p=before.project(old);if(!p)return;const [x,y]=p;
    if(x<1||y<1||x>before.w-2||y>before.h-2)return;
    const oldAngle=before.angle(x,y);
    if(Math.max(Math.abs(oldAngle*length(a)/(pa*span[0])-1),Math.abs(oldAngle*length(b)/(pa*span[1])-1))>.03)return;
    return p;
  }
  for(const [pos,aim] of [[[0,120000,0],[0,0,0]],[[50000,85000,20000],[0,0,0]],[[0,30000,0],[0,0,0]],[[0,-120000,0],[0,0,0]]]){
    for(const [kind,offset] of [['dolly',mul(pos,-.006)],['pan',[300,0,100]]]){
      const w=480,h=360,before=view(pos,aim,w,h),after=view(add(pos,offset),kind==='pan'?add(aim,offset):aim,w,h);
      let accepted=0,candidates=0,maximum=0,sum=0,peak=0,peakErr=0,total=0;
      for(const [cx,cy] of [[w/2,h/2],[w*.6,h*.45],[w*.35,h*.65],[w*.2,h*.2],[w*.8,h*.65]]){
        for(let dy=-5;dy<=5;dy++)for(let dx=-5;dx<=5;dx++){
          const x=Math.floor(cx)+dx,y=Math.floor(cy)+dy,d=after.ray(x,y),pa=after.angle(x,y);total++;
          const p=translationGuard(before,after,d,pa);
          const actual=after.integrateAt(x,y);peak=Math.max(peak,...actual);
          if(!p)continue;candidates++;
          const [u,v]=p,i=Math.floor(u),j=Math.floor(v),tx=u-i,ty=v-j;
          const n=[[i,j],[i+1,j],[i,j+1],[i+1,j+1]].map(([x,y])=>before.integrateAt(x,y));
          const hi=actual.map((_,k)=>Math.max(...n.map(v=>v[k]))),lo=actual.map((_,k)=>Math.min(...n.map(v=>v[k])));
          if(!hi.every((v,k)=>v-lo[k]<=.04*v+1e-12))continue;
          accepted++;
          const pred=actual.map((_,k)=>mix(mix(n[0][k],n[1][k],tx),mix(n[2][k],n[3][k],tx),ty));
          const err=Math.max(...actual.map((v,k)=>Math.abs(v-pred[k])));
          peakErr=Math.max(peakErr,err);
          const relative=err/Math.max(1e-12,...actual);
          maximum=Math.max(maximum,relative);sum+=relative**2;
        }
      }
      translationResults.push({pos,kind,total,candidates,accepted,maximum,rms:Math.sqrt(sum/Math.max(accepted,1)),peakError:peakErr/Math.max(peak,1e-12)});
    }
  }
  assert.ok(translationResults.some(r=>r.kind==='dolly'&&r.accepted>100));
  assert.ok(translationResults.some(r=>r.kind==='pan'&&r.accepted>100));
  assert.ok(translationResults.every(r=>r.maximum<.025&&r.peakError<.008));
  const inside=view([0,1000,0],[0,0,0],480,360);
  const moved=view([0,990,0],[0,0,0],480,360);
  assert.equal(translationGuard(inside,moved,moved.ray(240,180),moved.angle(240,180)),undefined);
  const far=view([0,120000,0],[0,0,0],480,360),jump=view([0,90000,0],[0,0,0],480,360);
  assert.equal(translationGuard(far,jump,jump.ray(240,180),jump.angle(240,180)),undefined);
}

// Isolate the new bulge field at full quality and compare the continuous
// performance grid against the previous fixed 64-cell grid.
let bulgeRayRelative=0,bulgeRayRgbRelative=0,bulgeRays=0;
let adaptiveMax=0,adaptiveRGBMax=0,adaptiveRays=0;
const baselineWork={cells:0},adaptiveWork={cells:0};
const adaptiveErrors=[];
const luminance=v=>v.reduce((sum,x,k)=>sum+x*[.2126,.7152,.0722][k],0);
function compareAdaptive(angle,az,camera,spacing){
  const a=integrate(angle,az,64,false,true,true,camera,spacing,true,true,false,baselineWork);
  const b=integrate(angle,az,64,false,true,true,camera,spacing,true,true,true,adaptiveWork);
  const peak=Math.max(...a);
  if(peak<=1e-9)return;
  adaptiveRays++;
  const error=Math.abs(luminance(b)/luminance(a)-1);
  adaptiveErrors.push(error);
  adaptiveMax=Math.max(adaptiveMax,error);
  adaptiveRGBMax=Math.max(adaptiveRGBMax,...a.map((v,k)=>Math.abs(v-b[k])/peak));
}
for(const camera of [[0,120000,0],[0,30000,0],[0,5000,0],[0,1000,0],[0,0,0],
  [27000,55,0],[60000,5000,0],[0,-30000,0],[0,2000,120000],[40000,600,30000]]){
  for(const spacing of [.0005,.0025,.008])for(let j=0;j<144;j++){
    const az=j*2.399963229728653,angle=Math.asin(-1+2*(j+.5)/144);
    const a=integrate(angle,az,96,false,true,true,camera,spacing,true,false);
    const b=integrate(angle,az,96,false,true,true,camera,spacing,true,true);
    const peak=Math.max(...a);
    if(peak>1e-9){
      bulgeRays++;
      bulgeRayRelative=Math.max(bulgeRayRelative,Math.abs(luminance(b)/luminance(a)-1));
      bulgeRayRgbRelative=Math.max(bulgeRayRgbRelative,...a.map((v,k)=>Math.abs(v-b[k])/peak));
    }
    compareAdaptive(angle,az,camera,spacing);
  }
}
for(let j=0;j<180;j++)compareAdaptive((j%15-7)*.0002,j*2.399963229728653,[27000,55,0],.0025);
assert.ok(bulgeRayRelative<.012&&bulgeRayRgbRelative<.012);
adaptiveErrors.sort((a,b)=>a-b);
const adaptiveP95=adaptiveErrors[Math.floor(.95*adaptiveErrors.length)];
assert.ok(adaptiveMax<.008&&adaptiveRGBMax<.008&&adaptiveP95<.003);
assert.ok(adaptiveWork.cells<.9*baselineWork.cells);
// At an integer crossing all previous node coordinates tend continuously
// to their old positions; the extra final cell starts with zero width.
for(let n=32;n<64;n++){
  const e=1e-7, left=n-e,right=n+e;
  for(let j=0;j<=n;j++)assert.ok(Math.abs(Math.min(1,j/left)-Math.min(1,j/right))<1e-8);
  assert.ok(1-n/right<1e-8);
}
const shader = source('galaxy-medium.ts');
assert.ok(shader.includes('const int steps = 96;') && shader.includes('const int steps = 32;'));
assert.ok(shader.includes('length(vec2(pixelWidth, longitudinalWidth))'));
assert.ok(!shader.includes('planarHalfSpan'));
assert.ok(shader.includes('GalaxyRayFilter rayFilter = galaxyRayFilter(ray);'));
assert.ok(shader.includes('oneMinusTransmission(opticalDepth.r, through.r)'));
console.log(JSON.stringify({ restoredArm, restoredFormation, maxFilterDifference, maxMeanDifference,
  maxIntegratedRelativeDifference, radialRejected, heightRejected, radialLutError, laneLutError,
  maxLutRelativeDifference, extraLutRays, checkerResults, translationResults, bulgeRays, bulgeMaxRelative, bulgeBrightRelative, bulgeMaxAbsolute,
  bulgeRayRelative, bulgeRayRgbRelative, adaptiveRays, adaptiveMax, adaptiveRGBMax, adaptiveP95, baselineWork, adaptiveWork, results }, null, 2));
