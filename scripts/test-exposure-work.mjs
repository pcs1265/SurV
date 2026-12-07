// Reference implementation of the original metering model, kept only for tests.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
const source=readFileSync(new URL('../src/exposure-model.ts',import.meta.url),'utf8');
const { meterDominantLuminance, advanceExposureEV, captureExposureEV, baselineMeter } = new Function(
  stripTypeScriptTypes(source).replace(/^export /gm,'') +
  '\n' + "function baselineMeter(\n  pixels, center = [.5, .5],\n  previousLog, moving = false,\n) {\n  const histogram = new Float64Array(bins);\n  const logs = new Float64Array(width * height);\n  const cx = Math.max(0, Math.min(1, center[0]));\n  const cy = 1 - Math.max(0, Math.min(1, center[1]));\n  for (let i = 0; i < logs.length; i++) {\n    const code = 256 * pixels[4 * i] + pixels[4 * i + 1];\n    logs[i] = Math.max(darkLimit, minLogLuminance + (maxLogLuminance - minLogLuminance) * code / 65535);\n  }\n  const offsets = [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, -1], [-1, 1], [1, 1]];\n  const affinity = (a, b) => Math.exp(-.5 * ((a - b) / 1.5) ** 2);\n  const local = new Float64Array(logs.length);\n  // First-ring coherence estimates connected area; a second ring propagates\n  // that support only along similar-luminance neighbours.\n  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {\n    const i = x + y * width;\n    let sum = 0, count = 0;\n    for (const [dx, dy] of offsets) {\n      const nx = x + dx, ny = y + dy;\n      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;\n      sum += affinity(logs[i], logs[nx + ny * width]);\n      count++;\n    }\n    local[i] = sum / Math.max(1, count);\n  }\n  let total = 0;\n  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {\n    const i = x + y * width;\n    const log = logs[i];\n    let support = 0, count = 0;\n    for (const [dx, dy] of offsets) {\n      const nx = x + dx, ny = y + dy;\n      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;\n      const j = nx + ny * width;\n      support += affinity(log, logs[j]) * local[j];\n      count++;\n    }\n    const coherence = .6 * local[i] + .4 * support / Math.max(1, count);\n    const dx = ((x + .5) / width - cx) / .26;\n    const dy = ((y + .5) / height - cy) / .26;\n    const spatial = .15 + .85 * Math.exp(-.5 * (dx * dx + dy * dy));\n    const visible = smoothUnit((log - darkLimit) / 4);\n    const weight = spatial * (.008 + .992 * visible)\n      * (1 + 1.5 * smoothUnit((log + 1) / 6)) * (.003 + .997 * coherence ** 2);\n    const position = Math.max(darkBin, (log - minLogLuminance) / binWidth);\n    const lower = Math.min(bins - 1, Math.floor(position));\n    const fraction = position - lower;\n    histogram[lower] += weight * (1 - fraction);\n    histogram[Math.min(bins - 1, lower + 1)] += weight * fraction;\n    total += weight;\n  }\n\n  // Integrate ALL luminance clusters, not just the largest local maximum.\n  // Histogram density reinforces large coherent regions without creating\n  // a winner-takes-all switch when two regions have similar areas.\n  const radius = 8;\n  const sigma = .75 / binWidth;\n  const kernel = Array.from({ length: radius + 1 }, (_, d) => Math.exp(-.5 * (d / sigma) ** 2));\n  let weightedEV = 0, mass = 0, brightnessMoment = 0;\n  for (let b = darkBin; b < bins; b++) {\n    if (histogram[b] <= 0) continue;\n    let density = 0;\n    for (let k = Math.max(darkBin, b - radius); k <= Math.min(bins - 1, b + radius); k++) {\n      density += histogram[k] * kernel[Math.abs(k - b)];\n    }\n    const log = minLogLuminance + b * binWidth;\n    // Mild, continuous temporal preference; never freeze or select a peak.\n    const history = previousLog === undefined || !Number.isFinite(previousLog)\n      ? 1 : 1 + (moving ? .20 : .10) * Math.exp(-.5 * ((log - previousLog) / 2) ** 2);\n    const vote = histogram[b] * Math.pow(density / Math.max(total, 1e-12), 1.2) * history;\n    const ev = b <= darkBin + 1 ? darkAdaptedEV : visualTargetEV(log);\n    mass += vote;\n    weightedEV += vote * ev;\n    // Soft highlight protection over coherent area, not a maximum pixel.\n    brightnessMoment += vote * 2 ** (-.25 * ev);\n  }\n  const meanEV = mass > 0 ? weightedEV / mass : darkAdaptedEV;\n  const highlightEV = mass > 0 ? -4 * Math.log2(brightnessMoment / mass) : darkAdaptedEV;\n  const ev = clampEV(.25 * meanEV + .75 * highlightEV);\n  // Retain the effective log luminance for the weak temporal preference.\n  return { ev, logLuminance: middleGrey - ev, support: mass / Math.max(total, 1e-12) };\n}\n\n" + '\nreturn { meterDominantLuminance, advanceExposureEV, captureExposureEV, baselineMeter };')();
let state=763;
const random=()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state/4294967296};
let maxEV=0,maxSupport=0;
for(let k=0;k<300;k++){
  const p=new Uint8Array(96*54*4);
  for(let i=0;i<p.length/4;i++){
    const v=Math.floor(65535*(k%4===0?random():k%4===1?Math.floor(random()*5)/4:k%4===2?Math.min(1,Math.max(0,.3+.2*Math.sin(i*.021)+.01*random())):0));
    p[4*i]=v>>8;p[4*i+1]=v&255;
  }
  const center=[random(),random()],previous=k%2?random()*45-30:undefined;
  const x=baselineMeter(p,center,previous,k%3===0),y=meterDominantLuminance(p,center,previous,k%3===0);
  maxEV=Math.max(maxEV,Math.abs(x.ev-y.ev));maxSupport=Math.max(maxSupport,Math.abs(x.support-y.support));
}
assert.ok(maxEV<1e-10&&maxSupport<1e-12);
let frames=0,rebases=0,maxPostEV=0,productError=0;
for(const [start,target] of [[0,16],[16,-12],[-12,16],[8,8.8],[12,11.1],[2,0]]){
  let ev=start,cap;
  for(let i=0;i<600;i++){
    ev=advanceExposureEV(ev,target,1/60);
    const c=captureExposureEV(ev,cap,true);
    if(c!==cap)rebases++;
    cap=c;
    maxPostEV=Math.max(maxPostEV,Math.abs(ev-cap));
    productError=Math.max(productError,Math.abs((2**cap*2**(ev-cap))/(2**ev)-1));
    frames++;
    assert.equal(captureExposureEV(ev,cap,false),ev);
    if(ev===target)break;
  }
}
assert.ok(maxPostEV<=1&&productError<1e-12&&rebases<frames/4);
console.log(JSON.stringify({meterCases:300,maxEV,maxSupport,frames,rebases,maxPostEV,productError},null,2));
