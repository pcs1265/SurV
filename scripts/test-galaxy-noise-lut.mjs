// Compare smooth trilinear reconstruction with the original float32 hash.
// The CPU test assumes ideal interpolation; actual GPU filter precision varies.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
const source = readFileSync(new URL('../src/galaxy-noise-lut.ts', import.meta.url), 'utf8');
const { broadNoiseLattice, broadNoiseMin, broadNoiseSize } = new Function(
  stripTypeScriptTypes(source).replace(/^export /gm, '') +
  '\nreturn { broadNoiseLattice, broadNoiseMin, broadNoiseSize };')();
const f = Math.fround;
const [w,h,d]=broadNoiseSize;
const table=Float32Array.from(broadNoiseLattice(),x=>{
  if(x===0)return 0;
  const step=2**Math.max(-24,Math.floor(Math.log2(x))-10);
  return Math.floor(x/step)*step;
});
const mix=(a,b,t)=>a+(b-a)*t;
const smooth=t=>t*t*(3-2*t);
function originalHash(key){
  const p=f(f(key)*f(.1031));
  let seed=f(p-Math.floor(p));
  seed=f(seed*f(seed+f(33.33)));
  const value=f(seed*f(seed+seed));
  return f(value-Math.floor(value));
}
function evaluate(point,read){
  const base=point.map(Math.floor), weights=point.map((v,i)=>smooth(v-base[i]));
  const [x,y,z]=base;
  const row=(dy,dz)=>mix(read(x,y+dy,z+dz),read(x+1,y+dy,z+dz),weights[0]);
  return mix(mix(row(0,0),row(1,0),weights[1]),mix(row(0,1),row(1,1),weights[1]),weights[2]);
}
const original=(x,y,z)=>originalHash(x+73*y+137*z);
const stored=(x,y,z)=>{
  const i=x-broadNoiseMin[0],j=y-broadNoiseMin[1],k=z-broadNoiseMin[2];
  assert.ok(i>=0&&i<w&&j>=0&&j<h&&k>=0&&k<d);
  return table[i+w*(j+h*k)];
};
let seed=11837;
const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296};
let maximum=0, rms=0, cases=100000;
for(let i=0;i<cases;i++){
  const point=[(2*random()-1)*70000*.00043,(2*random()-1)*14500*.0018,(2*random()-1)*70000*.00043];
  const error=Math.abs(evaluate(point,original)-evaluate(point,stored));
  maximum=Math.max(maximum,error);rms+=error*error;
}
assert.ok(maximum<.0005);
let minCloud=Infinity,minFine=Infinity;
for(let i=0;i<=100000;i++){
  const y=i/100000,t=Math.max(0,Math.min(1,(y-.12)/.58));
  const band=1000-700*smooth(t);
  minCloud=Math.min(minCloud,2*band*Math.hypot(.0016*Math.sqrt(1-y*y),.004*y));
  minFine=Math.min(minFine,2*band*Math.hypot(.0054*Math.sqrt(1-y*y),.011*y));
}
assert.ok(minCloud>1.5&&minFine>1.5);
console.log(JSON.stringify({cases,maxNoiseError:maximum,rmsNoiseError:Math.sqrt(rms/cases),bytes:table.length*2,minCloud,minFine},null,2));
