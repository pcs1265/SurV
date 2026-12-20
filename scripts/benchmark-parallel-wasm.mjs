import { Worker } from 'node:worker_threads';
import { availableParallelism } from 'node:os';
import { performance } from 'node:perf_hooks';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { installSurfaceWasm,wasmSimdActive } from '../src/surface-wasm.ts';
import { createAtmosphereColumnData } from '../src/atmosphere-column.ts';
import { opticalRanges,mergeOpticalRanges } from '../src/optical-partitions.ts';
const keys=[
  JSON.stringify([1.03,[.008,.004,.012],[.02,.001],false]),
  JSON.stringify([1.04,[.008,.008,.008],[.03,.002],true]),
  JSON.stringify([1.01,[1,1,1],[0,1],false]),
];
async function load(name){
  await installSurfaceWasm(Uint8Array.from(await readFile(new URL('../src/generated/'+name,import.meta.url))).buffer);
}
async function measure(fn){
  const times=[];
  for(let i=0;i<21;i++){
    const start=performance.now();
    const data=await fn(keys[i%3]);
    const ms=performance.now()-start;
    if(data.length!==576*768*4)throw Error('Invalid atlas size');
    if(i>=3)times.push(ms);
  }
  times.sort((a,b)=>a-b);
  return {medianMs:times[Math.floor(times.length/2)],p95Ms:times[Math.ceil(times.length*.95)-1]};
}
function next(worker){
  return new Promise((resolve,reject)=>{
    const cleanup=()=>{worker.off('message',onMessage);worker.off('error',onError);worker.off('exit',onExit);};
    const onMessage=value=>{cleanup();resolve(value);};
    const onError=error=>{cleanup();reject(error);};
    const onExit=code=>onError(Error('Worker exited: '+code));
    worker.once('message',onMessage);worker.once('error',onError);worker.once('exit',onExit);
  });
}
const js=await measure(createAtmosphereColumnData);
await load('surface-transport.wasm');
assert.equal(wasmSimdActive(),false);
const scalar=await measure(createAtmosphereColumnData);
await load('surface-transport-simd.wasm');
assert.equal(wasmSimdActive(),true);
const simd=await measure(createAtmosphereColumnData);
const count=Math.min(4,Math.max(1,Math.floor(availableParallelism()/2)));
const ranges=opticalRanges(count),workers=[];
try{
  const start=performance.now();
  const ready=ranges.map(()=>{
    const worker=new Worker(new URL('./benchmark-parallel-worker.mjs',import.meta.url));
    workers.push(worker);
    return next(worker);
  });
  const modes=await Promise.all(ready);
  assert.ok(modes.every(x=>x.ready&&x.simd));
  const startupMs=performance.now()-start;
  async function parallel(key){
    const parts=await Promise.all(ranges.map((range,i)=>{
      const pending=next(workers[i]);
      workers[i].postMessage({key,...range});
      return pending;
    }));
    return mergeOpticalRanges(ranges,parts);
  }
  for(const key of keys)assert.deepEqual(await parallel(key),createAtmosphereColumnData(key));
  const threaded=await measure(parallel);
  console.log(JSON.stringify({workload:'576x768 optical atlas, warm generation including copies/merge',
    logicalCpus:availableParallelism(),threads:count,startupMs,js,scalar,simd,threaded,
    simdVsScalar:scalar.medianMs/simd.medianMs,parallelVsSimd:simd.medianMs/threaded.medianMs,
    totalVsJs:js.medianMs/threaded.medianMs},null,2));
}finally{await Promise.all(workers.map(w=>w.terminate()));}
