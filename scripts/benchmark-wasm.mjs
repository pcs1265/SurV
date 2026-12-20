import { performance } from 'node:perf_hooks';
import { readFile } from 'node:fs/promises';
import { surfaceGrid } from '../src/surface-grid.ts';
import { surfaceState, erupt, volume } from '../src/surface-transport.ts';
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
const reference=sample();
const bytes=await readFile(new URL('../src/generated/surface-transport.wasm',import.meta.url));
await installSurfaceWasm(Uint8Array.from(bytes).buffer);
const wasm=sample();
if(Math.abs(reference.volume-wasm.volume)>1e-10*Math.max(1,Math.abs(reference.volume)))
  throw Error('Mass mismatch');
console.log(JSON.stringify({reference,wasm,speedup:reference.medianMs/wasm.medianMs,
  target:100, workload:'level-5 local eruption, including JS/WASM transfer'},null,2));
