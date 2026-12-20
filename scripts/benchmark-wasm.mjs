import { performance } from 'node:perf_hooks';
import { readFile } from 'node:fs/promises';
import { surfaceGrid } from '../src/surface-grid.ts';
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
const reference=sample(), cloudReference=cloudSample();
const bytes=await readFile(new URL('../src/generated/surface-transport.wasm',import.meta.url));
await installSurfaceWasm(Uint8Array.from(bytes).buffer);
const wasm=sample(),cloudWasm=cloudSample();
if(Math.abs(reference.volume-wasm.volume)>1e-10*Math.max(1,Math.abs(reference.volume)))
  throw Error('Mass mismatch');
console.log(JSON.stringify({reference,wasm,speedup:reference.medianMs/wasm.medianMs,
  cloud:{reference:cloudReference,wasm:cloudWasm,speedup:cloudReference.medianMs/cloudWasm.medianMs,workload:'48x48x6 three-tracer advection and mixing, warm fixed wind'},
  target:100, workload:'level-5 local eruption, including JS/WASM transfer'},null,2));
