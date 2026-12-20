import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { readFile } from 'node:fs/promises';
import { installSurfaceWasm, supportsWasmSimd, wasmSimdActive } from '../../src/surface-wasm.ts';
import { createAtmosphereColumnData } from '../../src/atmosphere-column.ts';
import { opticalRanges,mergeOpticalRanges } from '../../src/optical-partitions.ts';
import { cloudSphere,makeSphereFlux,updateSphereFlux,sphereMixing,advectMixColumns } from '../../src/cloud-sphere.ts';

const load=async name=>installSurfaceWasm(Uint8Array.from(await readFile(new URL('../../src/generated/'+name,import.meta.url))).buffer);
test('scalar and SIMD WASM agree; independent worker threads reconstruct every atlas texel',async()=>{
  assert.equal(supportsWasmSimd(),true);
  const key=JSON.stringify([1.04,[.008,.004,.012],[.03,.002],true]);
  const mesh=cloudSphere(12),n=mesh.count,t=makeSphereFlux(mesh),weights=sphereMixing(mesh,.035);
  const wind=Float64Array.from({length:n},(_,i)=>100*Math.sin(i));
  updateSphereFlux(mesh,t,wind,wind,6e6,1125);
  const inputs=Array.from({length:3},(_,k)=>Float64Array.from({length:n},(_,i)=>1+Math.sin(i+k)));
  function cloud(){
    const outputs=inputs.map(()=>new Float64Array(n));
    advectMixColumns(mesh,weights,t,inputs,outputs,outputs.map(()=>new Float64Array(n)));
    return outputs;
  }
  await load('surface-transport.wasm');
  assert.equal(wasmSimdActive(),false);
  const scalar=createAtmosphereColumnData(key),scalarCloud=cloud();
  await load('surface-transport-simd.wasm');
  assert.equal(wasmSimdActive(),true);
  const simd=createAtmosphereColumnData(key);
  assert.deepEqual(simd,scalar);
  assert.deepEqual(cloud(),scalarCloud);
  const ranges=opticalRanges(3);
  const parts=await Promise.all(ranges.map(range=>new Promise((resolve,reject)=>{
    const w=new Worker(new URL('./optical-thread-worker.mjs',import.meta.url),{workerData:{key,...range}});
    w.once('error',reject);
    w.once('exit',code=>{if(code!==0)reject(Error('Worker exit '+code));});
    w.once('message',message=>{if(!message.simd)reject(Error('SIMD not active in worker'));else resolve(message.part);});
  })));
  assert.deepEqual(mergeOpticalRanges(ranges,parts),simd);
});
