import test from 'node:test';
import assert from 'node:assert/strict';
import {gpuInputsEqual,diffuseViewKey} from '../../src/galaxy-cache-key.ts';
test('diffuse cache matches GPU coordinates without altering stellar position',()=>{
 const a=[30000,0,0],b=[30000.00001,0,0];
 assert.notDeepEqual(a,b);assert.ok(gpuInputsEqual(a,b));
 assert.equal(gpuInputsEqual(a,[30000.01,0,0]),false);
});
test('projection, raster size, mode and budget are part of the diffuse cache key',()=>{
 const key=(origin=[1,2,3],projection=[1,0,0,1],width=800,budget=220000,overview=false)=>diffuseViewKey(origin,projection,[1,0,0,1],width,600,overview,budget);
 assert.ok(gpuInputsEqual(key(),key()));
 assert.equal(gpuInputsEqual(key(),key([1,2,4])),false);
 assert.equal(gpuInputsEqual(key(),key(undefined,[1,0,0,2])),false);
 assert.equal(gpuInputsEqual(key(),key(undefined,undefined,1000)),false);
 assert.equal(gpuInputsEqual(key(),key(undefined,undefined,800,110000)),false);
 assert.equal(gpuInputsEqual(key(),key(undefined,undefined,800,220000,true)),false);
});
