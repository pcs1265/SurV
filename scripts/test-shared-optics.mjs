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
