// CPU algebra regression tests; GPU interpolation precision and timings
// still require WebGL2 measurements on the target device.
import assert from 'node:assert/strict';

const weights = [.306998819, .228374292, .094011014, .021415651, .002699634];
let blurError = 0, blurCases = 0;
for (let n = 1; n <= 257; n++) {
  const pixels = Array.from({ length: n }, (_, i) => Math.sin(i * 1.2 + n) ** 2 * 100);
  const read = i => pixels[Math.max(0, Math.min(n - 1, i))];
  const sample = x => {
    const lo = Math.floor(x), f = x - lo;
    return read(lo) * (1 - f) + read(lo + 1) * f;
  };
  for (let i = 0; i < n; i++) {
    let baseline = weights[0] * read(i), paired = baseline;
    for (let j = 1; j <= 4; j++) baseline += weights[j] * (read(i + j) + read(i - j));
    for (const j of [1, 3]) {
      const weight = weights[j] + weights[j + 1], offset = j + weights[j + 1] / weight;
      paired += weight * (sample(i + offset) + sample(i - offset));
    }
    blurError = Math.max(blurError, Math.abs(baseline - paired));
    blurCases++;
  }
}
assert.ok(blurError < 1e-10);

const oneMinusExp = x => x < .01 ? x * (1 - x * (.5 - x / 6)) : 1 - Math.exp(-x);
function vertical(h, w) {
  if (w < .00001) return Math.exp(-h);
  return h >= w ? Math.exp(-(h - w)) * oneMinusExp(2 * w) / (2 * w)
    : (oneMinusExp(w + h) + oneMinusExp(w - h)) / (2 * w);
}
let verticalError = 0, verticalCases = 0;
for (let i = 0; i <= 200; i++) {
  const height = (i - 100) * 150;
  for (let j = 0; j <= 150; j++) {
    const half = j === 0 ? 0 : 10 ** (-4 + 8 * j / 150);
    for (const flare of [1, 1.2, 1.6]) for (const k of [175, 310, 440, 920, 2900]) {
      const baseline = vertical(Math.abs(height) / (k * flare), half / (k * flare)) / flare;
      const factored = vertical(Math.abs(height / flare) / k, (half / flare) / k) / flare;
      verticalError = Math.max(verticalError, Math.abs(baseline - factored));
      verticalCases++;
    }
  }
}
assert.ok(verticalError < 1e-12);

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const smooth = (a, b, x) => { const t = clamp((x-a)/(b-a),0,1); return t*t*(3-2*t); };
let filterError = 0, filterCases = 0;
for (let i = 0; i <= 500; i++) {
  const y = -1 + 2 * i / 500, az = i * 2.399963229728653;
  const unit = [Math.sqrt(1-y*y)*Math.cos(az),y,Math.sqrt(1-y*y)*Math.sin(az)];
  for (const scale of [0,1e-5,.1,.5,1,1.5]) {
    const ray = unit.map(v=>v*scale);
    const bandwidth = 1000-700*smooth(.12,.70,Math.abs(ray[1]));
    const longitudinal = ray.map(v=>v*2*bandwidth);
    const planar = bandwidth*Math.hypot(ray[0],ray[2]);
    assert.ok(Math.abs(Math.log2(Math.max(1,Math.hypot(0,planar)*1024/140000)) -
      Math.log2(Math.max(1,planar*1024/140000))) < 1e-12);
    for (const freq of [[.00043,.0018,.00043],[.0016,.004,.0016],[.0054,.011,.0054]]) {
      const old = smooth(.5,1.5,Math.hypot(...longitudinal.map((v,j)=>v*freq[j])));
      const next = smooth(.5,1.5,Math.sqrt(longitudinal.reduce((sum,v,j)=>sum+v*v*freq[j]*freq[j],0)));
      filterError = Math.max(filterError,Math.abs(old-next));
      filterCases++;
    }
  }
}
assert.ok(filterError < 1e-12);
// Moving global mesopic adaptation factors from fragment to frame scope
// preserves the same real-valued model. Check broad exposure/radiance range.
let mesopicCases=0,mesopicError=0;
for(let i=0;i<=360;i++){
  const ev=-20+i*.1,cap=Math.floor(ev),post=2**(ev-cap),exposure=2**cap*post;
  const scale=40000/Math.max(1e-8,exposure),adapted=1-smooth(7,17,ev);
  for(let j=0;j<=160;j++){
    const signal=2**(-60+j*.5);
    const original=signal*40000/Math.max(1e-8,exposure);
    const current=signal*scale;
    const oldCone=Math.max(.58*smooth(.001,.035,signal),smooth(Math.log2(.005),Math.log2(5),Math.log2(Math.max(1e-12,original))),1-smooth(7,17,Math.log2(exposure)));
    const newCone=Math.max(.58*smooth(.001,.035,signal),smooth(Math.log2(.005),Math.log2(5),Math.log2(Math.max(1e-12,current))),adapted);
    mesopicError=Math.max(mesopicError,Math.abs(oldCone-newCone));mesopicCases++;
  }
}
assert.ok(mesopicError<1e-12);
console.log(JSON.stringify({blurCases,blurError,verticalCases,verticalError,filterCases,filterError,mesopicCases,mesopicError},null,2));
