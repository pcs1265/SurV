// Compact orbit representation and zero-contribution atmospheric branches.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
const source = readFileSync(new URL('../src/black-hole-orbits.ts', import.meta.url), 'utf8');
const criticalImpact = 3 * Math.sqrt(3) / 2;
const implementation = stripTypeScriptTypes(source.slice(source.indexOf('const columnsPerBranch'), source.indexOf('export function createBlackHoleOrbitTable')));
const { trajectoryData, inverseTrajectoryData, inverseRows, columns, rows, angleStep, impactAt } = new Function('criticalImpact',
  implementation + '\nreturn { trajectoryData, inverseTrajectoryData, inverseRows, columns, rows, angleStep, impactAt };')(criticalImpact);
const compact = trajectoryData();
assert.equal(compact.data.length, columns * rows * 2);
assert.equal(compact.exits.length, columns);
// Reproduce the previous RGBA layout and RKN state independently.
const baseline = new Float32Array(columns * rows * 4);
const force = u => 1.5 * u * u - u;
for (let x = 0; x < columns; x++) {
  let u = 0, v = 1 / impactAt(x), exit = -1, done = false;
  const h = angleStep, h2 = h * h;
  for (let y = 0; y < rows; y++) {
    const i = (y * columns + x) * 4;
    baseline[i] = u; baseline[i + 1] = v;
    if (done || y === rows - 1) continue;
    const a = force(u);
    const b = force(u + .5 * h * v + .125 * h2 * a);
    const c = force(u + h * v + .5 * h2 * b);
    const nu = u + h * v + h2 * (a + 2 * b) / 6;
    const nv = v + h * (a + 4 * b + c) / 6;
    if (y > 0 && nu <= 0) { exit = h * (y + u / (u - nu)); u = 0; done = true; }
    else if (nu >= 1) { u = 1; done = true; }
    else u = nu;
    v = nv;
  }
  for (let y = 0; y < rows; y++) baseline[(y * columns + x) * 4 + 2] = exit;
}
let states = 0;
for (let y = 0; y < rows; y++) for (let x = 0; x < columns; x++) {
  const i = y * columns + x;
  assert.equal(compact.data[2*i], baseline[4*i]);
  assert.equal(compact.data[2*i+1], baseline[4*i+1]);
  assert.equal(compact.exits[x], baseline[4*i+2]);
  states++;
}
const mix=(a,b,t)=>a+(b-a)*t;
let seed=3817;
const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
function interpolation(read,x,y){
  const loX=Math.floor(x),loY=Math.floor(y),hiX=Math.min(loX+1,columns-1),hiY=Math.min(loY+1,rows-1);
  return mix(mix(read(loX,loY),read(hiX,loY),x-loX),mix(read(loX,hiY),read(hiX,hiY),x-loX),y-loY);
}
for(let i=0;i<50000;i++){
  const x=random()*(columns-1),y=random()*(rows-1);
  for(let c=0;c<2;c++) assert.equal(interpolation((a,b)=>baseline[4*(b*columns+a)+c],x,y),
    interpolation((a,b)=>compact.data[2*(b*columns+a)+c],x,y));
  assert.equal(interpolation((a,b)=>baseline[4*(b*columns+a)+2],x,0),
    mix(compact.exits[Math.floor(x)],compact.exits[Math.min(Math.floor(x)+1,columns-1)],x-Math.floor(x)));
}
// The inverse lookup suggests a bracket on the original dyadic grid.
// Check the verified bracket against the old binary search, including
// float32 interpolation inputs and fallback for near-turning observers.
const inverse = inverseTrajectoryData(compact.data, compact.exits);
const sampleU=(x,t)=>interpolation((i,j)=>compact.data[2*(j*columns+i)],x,Math.max(0,Math.min(rows-1,t/angleStep)));
let inverseHits=0,inverseCases=100000,maxAngleDifference=0,maxWeakDifference=0;
for(let i=0;i<inverseCases;i++){
  const x=(i%2?columns/2:0)+random()*(columns/2-1),loX=Math.floor(x);
  const exit=mix(compact.exits[loX],compact.exits[loX+1],x-loX);
  const hi=exit>=0?.5*exit:(rows-1)*angleStep,upper=sampleU(x,hi),u=random()*Math.min(.85,upper);
  let left=0,right=hi;
  for(let j=0;j<10;j++){const mid=(left+right)*.5;if(sampleU(x,mid)<u)left=mid;else right=mid;}
  if(u>0&&u<.95*upper){
    const y=u/upper*(inverseRows-1),loY=Math.floor(y),hiY=Math.min(inverseRows-1,loY+1);
    const hint=mix(mix(inverse[loY*columns+loX],inverse[loY*columns+loX+1],x-loX),
      mix(inverse[hiY*columns+loX],inverse[hiY*columns+loX+1],x-loX),y-loY);
    const cell=Math.min(1023,Math.floor(hint*1024)),a=hi*cell/1024,b=hi*(cell+1)/1024;
    if(sampleU(x,a)<u&&sampleU(x,b)>=u){
      inverseHits++;
      assert.ok(Math.abs(a-left)<1e-12&&Math.abs(b-right)<1e-12);
      const angle=(a,b)=>mix(a,b,Math.max(0,Math.min(1,(u-sampleU(x,a))/Math.max(1e-8,sampleU(x,b)-sampleU(x,a)))));
      maxAngleDifference=Math.max(maxAngleDifference,Math.abs(angle(a,b)-angle(left,right)));
    }
  }
  const alpha=random()*Math.PI,delta=random()*.2,r=Math.cos(alpha),t=Math.sin(alpha),c=Math.cos(delta),sn=Math.sin(delta);
  maxWeakDifference=Math.max(maxWeakDifference,Math.abs(Math.cos(alpha+delta)-(r*c-t*sn)),Math.abs(Math.sin(alpha+delta)-(t*c+r*sn)));
}
assert.ok(inverseHits>inverseCases*.85&&maxAngleDifference<1e-12&&maxWeakDifference<1e-14);
console.log(JSON.stringify({inverseCases,inverseHits,maxAngleDifference,maxWeakDifference,inverseBytes:inverse.byteLength},null,2));
// Exercise the actual algebra of the old and gated solar source sums.
// Coefficients, densities, source radiances and transmission are nonnegative.
const positive=()=>random()<.4?0:random()*4;
let skippedSolar=0, totalSolar=0, cases=100000;
for(let i=0;i<cases;i++){
  const gasR=positive(),gasM=positive(),segmentR=positive(),segmentM=positive();
  const deck=positive(),cloud=positive(),emission=positive();
  const sources=Array.from({length:i%3},()=>({sun:positive(),visible:positive(),transmitted:positive(),phaseR:positive(),phaseM:positive(),cloudLight:positive()}));
  function integrate(gated){
    let light=emission,deckLight=0,cloudLight=0;
    const needsGas=(gasR>0&&segmentR>0)||(gasM>0&&segmentM>0);
    const needsDeck=deck>.0002,needsCloud=cloud>.0001;
    for(const s of sources){
      if(gated)totalSolar++;
      if(gated&&(!needsGas&&!needsDeck&&!needsCloud||s.sun<=0)){skippedSolar++;continue;}
      if(s.visible<=0)continue;
      const direct=s.sun*s.visible*s.transmitted;
      if(gated&&direct<=0)continue;
      if(!gated||needsGas)light+=direct*(s.phaseR*gasR*segmentR+s.phaseM*gasM*segmentM);
      if(!gated||needsDeck)deckLight+=direct;
      if(!gated||needsCloud)cloudLight+=direct*s.cloudLight;
    }
    if(needsDeck)light+=deck*deckLight;
    if(needsCloud)light+=cloudLight;
    return light;
  }
  assert.equal(integrate(false),integrate(true));
}
assert.ok(skippedSolar>0);
console.log(JSON.stringify({states,interpolatedRays:50000,oldOrbitBytes:baseline.byteLength,
  newOrbitBytes:compact.data.byteLength+compact.exits.byteLength,cases,skippedSolar,totalSolar},null,2));

// The solid-world night-side bound must never cull a visible portion of
// a finite stellar disk. Exercise rays on both sides of their tangent,
// including shallow chords and binary lights. Sample the original visibility
// equation independently of the endpoint bound.
let darkIntervals = 0;
const darkCases = 30000;
for (let i = 0; i < darkCases; i++) {
  const b2 = random() * 1.44;
  const outer = Math.sqrt(Math.max(0, 1.44 - b2));
  const inner = Math.sqrt(Math.max(0, 1 - b2));
  const sign = i % 2 ? 1 : -1;
  const a = sign * mix(inner, outer, random());
  const b = sign * mix(inner, outer, random());
  const front = Math.max(a, b), back = Math.min(a, b);
  const stars = Array.from({length: 1 + i % 2}, () => {
    const slope = 2 * random() - 1;
    const base = Math.sqrt(b2 * (1 - slope * slope)) * Math.cos(2 * Math.PI * random());
    return {base, slope, angular: .0001 + .04 * random()};
  });
  const maxR2 = Math.max(1, b2 + Math.max(front * front, back * back));
  const maxR = Math.sqrt(maxR2), horizon = Math.sqrt(maxR2 - 1);
  const dark = stars.every(s =>
    Math.max(s.base + front * s.slope, s.base + back * s.slope) + horizon
      <= -s.angular * maxR - 1e-5);
  if (!dark) continue;
  darkIntervals++;
  for (let j = 0; j <= 64; j++) {
    const z = mix(back, front, j / 64);
    const r = Math.max(1, Math.sqrt(b2 + z * z));
    const dip = Math.sqrt(Math.max(0, 1 - 1 / (r * r)));
    for (const s of stars) assert.ok((s.base + z * s.slope) / r + dip <= -s.angular);
  }
}
// Absorption without sources composes multiplicatively. Compare the
// single cumulative-column update with multiple positive subcolumns.
for (let i = 0; i < 10000; i++) {
  const pieces = Array.from({length: 3 + i % 23}, () => random() * 2);
  const coefficient = random() * 4;
  const stepped = pieces.reduce((transmission, column) => transmission * Math.exp(-coefficient * column), 1);
  const combined = Math.exp(-coefficient * pieces.reduce((sum, column) => sum + column, 0));
  assert.ok(Math.abs(stepped - combined) < 1e-12);
}
assert.ok(darkIntervals > 1000);
console.log(JSON.stringify({darkCases, darkIntervals, absorptionCases: 10000}, null, 2));

// Check the selective source-sampling policy against analytic exponential
// columns, separately from the real shader comparison. Unit incident light;
// the optical column and final transmission are unchanged by subdivision.
let clearSeed = 6371;
const clearRandom = () => {
  clearSeed = (Math.imul(clearSeed, 1664525) + 1013904223) >>> 0;
  return clearSeed / 4294967296;
};
const smooth = (a, b, x) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const clearCases = 30000;
let clearReduced = 0, clearOldSamples = 0, clearNewSamples = 0;
let maxClearError = 0, sumClearError = 0;
for (let i = 0; i < clearCases; i++) {
  const b2 = clearRandom() * .8, mu = .45 + .55 * clearRandom();
  const tau = clearRandom() * .3, baselineSteps = 3 + Math.floor(clearRandom() * 7);
  const height = .03 + .5 * clearRandom(), g = .75 * clearRandom(), cosine = 2 * clearRandom() - 1;
  const phase = .1875 * (1 + cosine * cosine)
    + .25 * (1 - g * g) / (1 + g * g - 2 * g * cosine) ** 1.5;
  const weight = (1 - smooth(.35, .65, b2)) * smooth(.55, .85, mu)
    * (1 - smooth(.06, .22, tau));
  const candidateSteps = Math.max(2, Math.ceil(baselineSteps * (1 - .5 * weight)));
  if (b2 >= .65 || mu <= .55 || tau >= .22) assert.equal(candidateSteps, baselineSteps);
  assert.ok(candidateSteps >= 2 && candidateSteps <= baselineSteps);
  clearOldSamples += baselineSteps;
  clearNewSamples += candidateSteps;
  if (candidateSteps < baselineSteps) clearReduced++;
  const normalization = 1 - Math.exp(-1 / height);
  const column = z => tau * (Math.exp(-z / height) - Math.exp(-1 / height)) / normalization;
  function integrate(steps) {
    let light = 0, transmission = 1;
    for (let j = 0; j < steps; j++) {
      const a = 1 - j / steps, b = 1 - (j + 1) / steps;
      const depth = column(b) - column(a);
      const source = Math.exp(-column((a + b) / 2) / mu) * phase;
      const through = Math.exp(-depth);
      light += transmission * (1 - through) * source;
      transmission *= through;
    }
    assert.ok(Math.abs(transmission - Math.exp(-tau)) < 1e-12);
    return light;
  }
  const error = Math.abs(integrate(baselineSteps) - integrate(candidateSteps));
  maxClearError = Math.max(maxClearError, error);
  sumClearError += error;
}
assert.ok(clearReduced > 5000 && clearNewSamples < clearOldSamples);
assert.ok(maxClearError < .003 && sumClearError / clearCases < .00003);
console.log(JSON.stringify({clearCases, clearReduced, clearOldSamples, clearNewSamples,
  maxClearError, meanClearError: sumClearError / clearCases}, null, 2));
