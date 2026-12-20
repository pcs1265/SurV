import { createAtmosphereColumnData } from '../src/atmosphere-column.ts';
import { performance } from 'node:perf_hooks';
import { readFile } from 'node:fs/promises';
import { surfaceGrid, surfaceNeighborhood } from '../src/surface-grid.ts';
import { surfaceState, erupt, volume } from '../src/surface-transport.ts';
import { cloudSphere, makeSphereFlux, updateSphereFlux, sphereMixing, advectMixColumns } from '../src/cloud-sphere.ts';
import { installSurfaceWasm } from '../src/surface-wasm.ts';

const grid=surfaceGrid(5), repetitions=30;
function sample() {
  const s=surfaceState(grid,8e5,.8,.2);
  const times=[];
  for(let i=0;i<repetitions+5;i++){
    const vent=(i*7919)%grid.n;
    const start=performance.now();
    erupt(s,vent,1000*s.area[vent],1450,.7);
    const elapsed=performance.now()-start;
    if(i>=5) times.push(elapsed);
  }
  times.sort((a,b)=>a-b);
  return {medianMs:times[Math.floor(times.length/2)],p95Ms:times[Math.ceil(times.length*.95)-1],volume:volume(s)};
}
function cloudSample(){
  const mesh=cloudSphere(48),t=makeSphereFlux(mesh),weights=sphereMixing(mesh,.035),n=mesh.count;
  const wind=Float64Array.from({length:n},(_,i)=>100*Math.sin(i));
  updateSphereFlux(mesh,t,wind,wind,6e6,1125);
  let input=Array.from({length:3},(_,k)=>Float64Array.from({length:n},(_,i)=>1+Math.sin(i+k)));
  let output=input.map(()=>new Float64Array(n));const scratch=input.map(()=>new Float64Array(n));
  const times=[];
  for(let i=0;i<80;i++){
    const start=performance.now();
    advectMixColumns(mesh,weights,t,input,output,scratch);
    if(i>=20)times.push(performance.now()-start);
    [input,output]=[output,input];
  }
  times.sort((a,b)=>a-b);
  return {medianMs:times[Math.floor(times.length/2)],p95Ms:times[Math.ceil(times.length*.95)-1]};
}
function impactSample(){
  const queries=Array.from({length:200},(_,i)=>{
    const y=(i+.5)/100-1,r=Math.sqrt(1-y*y),a=i*2.3999632297;
    return [r*Math.cos(a),y,r*Math.sin(a),.04+(i%8)*.012];
  });
  const scan=([x,y,z,r])=>{
    const ids=[];
    for(let i=0;i<grid.n;i++)
      if((grid.x[i]-x)**2+(grid.y[i]-y)**2+(grid.z[i]-z)**2<r*r)ids.push(i);
    return ids;
  };
  const indexed=q=>surfaceNeighborhood(grid,...q);
  for(const q of queries){
    if(scan(q).join(',')!==indexed(q).join(','))throw Error('Neighborhood mismatch');
  }
  function timing(fn){
    const times=[];
    for(let k=0;k<15;k++){
      const start=performance.now();
      for(const q of queries)fn(q);
      times.push(performance.now()-start);
    }
    times.sort((a,b)=>a-b);
    return {medianMs:times[7],p95Ms:times[14]};
  }
  const reference=timing(scan),optimized=timing(indexed);
  return {reference,optimized,speedup:reference.medianMs/optimized.medianMs,workload:'200 impact neighborhoods at level 5'};
}
function opticalSample(){
  const profiles=[
    JSON.stringify([1.03,[.008,.004,.012],[.02,.001],false]),
    JSON.stringify([1.04,[.008,.008,.008],[.03,.002],true]),
    JSON.stringify([1.01,[1,1,1],[0,1],false]),
  ];
  const times=[];
  for(let i=0;i<21;i++){
    const start=performance.now();
    const atlas=createAtmosphereColumnData(profiles[i%profiles.length]);
    if(atlas.length!==576*768*4)throw Error('Wrong optical atlas size');
    if(i>=3)times.push(performance.now()-start);
  }
  times.sort((a,b)=>a-b);
  return {medianMs:times[Math.floor(times.length/2)],p95Ms:times[Math.ceil(times.length*.95)-1]};
}
const impact=impactSample(),reference=sample(), cloudReference=cloudSample(), opticalReference=opticalSample();
const bytes=await readFile(new URL('../src/generated/surface-transport.wasm',import.meta.url));
await installSurfaceWasm(Uint8Array.from(bytes).buffer);
const wasm=sample(),cloudWasm=cloudSample(),opticalWasm=opticalSample();
if(Math.abs(reference.volume-wasm.volume)>1e-10*Math.max(1,Math.abs(reference.volume)))
  throw Error('Mass mismatch');
console.log(JSON.stringify({reference,wasm,speedup:reference.medianMs/wasm.medianMs,
  impact,
  optical:{reference:opticalReference,wasm:opticalWasm,speedup:opticalReference.medianMs/opticalWasm.medianMs,workload:'full 576x768 optical column atlas including output copy'},
  cloud:{reference:cloudReference,wasm:cloudWasm,speedup:cloudReference.medianMs/cloudWasm.medianMs,workload:'48x48x6 three-tracer advection and mixing, warm fixed wind'},
  target:100, workload:'level-5 local eruption, including JS/WASM transfer'},null,2));
