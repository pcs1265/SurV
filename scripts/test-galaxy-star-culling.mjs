// Verify conservative BVH rejection against the original vertex clip test,
// including split-position rebasing, off-centre perspective and background directions.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
const source=readFileSync(new URL('../src/galaxy-star-visibility.ts',import.meta.url),'utf8');
const {createStarVisibility}=new Function(stripTypeScriptTypes(source).replace(/^import .*;\s*$/gm,'').replace(/^export /gm,'')+'\nreturn {createStarVisibility};')();
const f=Math.fround,add=(a,b)=>f(f(a)+f(b)),mul=(a,b)=>f(f(a)*f(b));
const norm=a=>{const l=Math.hypot(...a);return a.map(v=>v/l)};
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
let state=16423;
const rand=()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state/4294967296};
const background=1900,positions=[];
for(let i=0;i<background;i++){
  const y=2*rand()-1,a=rand()*2*Math.PI,r=Math.sqrt(1-y*y);
  positions.push(r*Math.cos(a),y,r*Math.sin(a));
}
for(let i=0;i<6500;i++){
  const a=2*Math.PI*rand(),r=70000*Math.sqrt(rand());
  positions.push(r*Math.cos(a),2000*(rand()-.5),r*Math.sin(a));
}
const index=createStarVisibility(positions,background),count=positions.length/3;
const low=x=>f(x-f(x));
function projection(aspect,cx,cy){
  const near=.000002,far=850000,sy=1/Math.tan(24*Math.PI/180),sx=sy/aspect;
  return [sx,0,0,0,0,sy,0,0,2*cx-1,1-2*cy,-(far+near)/(far-near),-1,0,0,-2*far*near/(far-near),0];
}
function orientation(forward){
  const d=norm(forward),r=norm(cross(d,Math.abs(d[1])>.99?[0,0,1]:[0,1,0])),u=cross(r,d);
  return [r[0],u[0],-d[0],r[1],u[1],-d[1],r[2],u[2],-d[2]];
}
function clip(i,p,v,o,margin){
  const b=i<background,off=[0,1,2].map(k=>b?f(positions[3*i+k]):add(f(f(positions[3*i+k])-f(o[k])),f(low(positions[3*i+k])-low(o[k]))));
  const q=[0,1,2].map(k=>add(add(mul(v[k],off[0]),mul(v[k+3],off[1])),mul(v[k+6],off[2])));
  const c=[0,1,2,3].map(k=>add(add(add(mul(p[k],q[0]),mul(p[k+4],q[1])),mul(p[k+8],q[2])),b?0:f(p[k+12])));
  if(b)c[2]=0;
  return !(Math.abs(c[0])>mul(c[3],f(1+f(margin[0])))||Math.abs(c[1])>mul(c[3],f(1+f(margin[1])))||Math.abs(c[2])>c[3]);
}
let cases=0,total=0,submitted=0,actuallyVisible=0,indexedCases=0,misses=0;
for(let k=0;k<240;k++){
  const o=k%5===0?[0,0,0]:k%5===1?positions.slice(3*(background+k),3*(background+k)+3).map((v,i)=>v+(i===0?1e-5:0)):
    k%5===2?[0,220000,0]:k%5===3?[100000,20000,-50000]:[(rand()-.5)*150000,(rand()-.5)*25000,(rand()-.5)*150000];
  const aim=k%3===0&&Math.hypot(...o)>0?o.map(x=>-x):[2*rand()-1,2*rand()-1,2*rand()-1];
  const v=orientation(aim),p=projection(.6+rand()*2,.15+.7*rand(),.15+.7*rand()),margin=[8/(250+rand()*1800),8/(240+rand()*1100)];
  const result=index.select(p,v,o,margin),list=result.indexed?Array.from(index.indices.subarray(0,result.count)):Array.from({length:count},(_,i)=>i);
  assert.equal(list.length,result.count);
  for(let j=1;j<list.length;j++)assert.ok(list[j]>list[j-1]);
  const included=new Set(list);
  for(let i=0;i<count;i++)if(clip(i,p,v,o,margin)){
    actuallyVisible++;
    if(!included.has(i))misses++;
  }
  assert.equal(misses,0);
  const again=index.select(p,v,o,margin);
  assert.equal(again.count,result.count);assert.equal(again.changed,false);
  total+=count;submitted+=result.count;cases++;if(result.indexed)indexedCases++;
}
assert.ok(submitted<total*.8&&indexedCases>0);
console.log(JSON.stringify({cases,total,submitted,actuallyVisible,indexedCases,misses},null,2));
