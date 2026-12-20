import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { cloudSphere, makeSphereFlux, updateSphereFlux, sphereMixing, mixSphereColumns, advectMixColumns } from '../../src/cloud-sphere.ts';
import { transportCloudFields } from '../../src/cloud-transport.ts';
import { installSurfaceWasm } from '../../src/surface-wasm.ts';

test('WASM advection and diffusion match separate reference passes across winds, layers and meshes',async()=>{
  const bytes=await readFile(new URL('../../src/generated/surface-transport.wasm',import.meta.url));
  await installSurfaceWasm(Uint8Array.from(bytes).buffer);
  const scenarios=[4,12,48].map(n=>{
    const mesh=cloudSphere(n), weights=sphereMixing(mesh,.035),t=makeSphereFlux(mesh);
    const input=Array.from({length:3},(_,k)=>Float64Array.from({length:mesh.count},(_,i)=>1+Math.sin(i*.3+k)));
    return {mesh,weights,t,input};
  });
  for(let tick=0;tick<5;tick++)for(const {mesh,weights,t,input} of scenarios){
    const n=mesh.count;
    if(tick%2===0)updateSphereFlux(mesh,t,Float64Array.from({length:n},(_,i)=>300*Math.sin(i+tick)),
      Float64Array.from({length:n},(_,i)=>180*Math.cos(i*.3+tick)),6e6,1125);
    const expected=input.map(()=>new Float64Array(n));
    transportCloudFields(t,...input,...expected);
    mixSphereColumns(mesh,weights,expected,expected.map(()=>new Float64Array(n)));
    for(const count of [1,2,3]){
      const actual=input.slice(0,count).map(()=>new Float64Array(n));
      advectMixColumns(mesh,weights,t,input.slice(0,count),actual,actual.map(()=>new Float64Array(n)));
      for(let k=0;k<count;k++){
        assert.deepEqual(actual[k],expected[k]);
        const mass=f=>f.reduce((sum,v,i)=>sum+v*mesh.area[i],0);
        assert.ok(Math.abs(mass(actual[k])-mass(input[k]))<1e-10);
      }
    }
    input.forEach((f,k)=>f.set(expected[k]));
  }
});
