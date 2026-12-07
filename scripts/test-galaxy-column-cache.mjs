// CPU float32 model of the RGBA8 observer cache. Does not replace GPU tests.
import assert from 'node:assert/strict';
const f=Math.fround;
const maxCode=16777215, range=16, extinction=[1.45,2.2,3.25];
function pack(column){
  const code=Math.min(maxCode,Math.floor(f(f(f(Math.min(range,Math.max(0,column))/range)*maxCode)+.5)));
  const hi=Math.floor(code/65536), rest=code-hi*65536, mid=Math.floor(rest/256);
  return [hi,mid,rest-mid*256].map(x=>f(x/255));
}
function unpack(rgb){
  const bytes=rgb.map(x=>Math.floor(f(f(x*255)+.5)));
  return bytes[0]*65536+bytes[1]*256+bytes[2];
}
let maxColumnError=0,maxTransmissionError=0,maxRelativeError=0;
for(let i=0;i<=1000000;i++){
  const column=f(i*range/1000000);
  const code=unpack(pack(column));
  const decoded=f(code*f(range/maxCode));
  maxColumnError=Math.max(maxColumnError,Math.abs(decoded-column));
  for(const k of extinction){
    const actual=Math.exp(-k*column),cached=code===maxCode?0:Math.exp(-k*decoded);
    maxTransmissionError=Math.max(maxTransmissionError,Math.abs(actual-cached));
    if(actual>1e-9)maxRelativeError=Math.max(maxRelativeError,Math.abs(cached/actual-1));
  }
}
assert.ok(maxColumnError<.000003);
assert.ok(maxTransmissionError<.000005);
assert.ok(maxRelativeError<.00001);
assert.ok(Math.exp(-1.45*range)<8.5e-11);
// Nonnegative cells: the reference encoder is exactly saturated beyond 3,
// and the observer cache is exactly saturated beyond 16.
let seed=613,cells=0,skipped=0;
const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296};
for(let i=0;i<20000;i++){
  const density=Array.from({length:32},()=>random()**4*3);
  const total=density.reduce((a,b)=>a+b,0);
  for(const limit of [3,16]){
    let sum=0,used=0;
    for(const cell of density){sum+=cell;used++;if(sum>=limit){sum=limit;break;}}
    assert.equal(Math.min(total,limit),Math.min(sum,limit));
    cells+=density.length;skipped+=density.length-used;
  }
}
console.log(JSON.stringify({maxColumnError,maxTransmissionError,maxRelativeError,cells,skipped},null,2));
