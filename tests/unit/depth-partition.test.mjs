import test from 'node:test';
import assert from 'node:assert/strict';
import {chooseLocalDepthRange} from '../../src/engine/rendering/core/depth-partition.ts';
test('separated local geometry tightens both clip planes',()=>{
 assert.deepEqual(chooseLocalDepthRange({near:1e-9,far:1e6},{near:1e-5,far:2e-5},.01,true),{near:5e-6,far:2.5e-5});
 assert.deepEqual(chooseLocalDepthRange({near:0,far:100},{near:2,far:4},20,false),{near:1,far:5});
});
test('overlapping and unknown celestial bounds retain shared depth',()=>{
 const view={near:.001,far:100},local={near:2,far:4};
 for(const far of [-Infinity,NaN,3,4,5])assert.equal(chooseLocalDepthRange(view,local,far,true),undefined);
 assert.equal(chooseLocalDepthRange(view,{near:.001,far:4},50,true),undefined);
 assert.equal(chooseLocalDepthRange(view,{near:Infinity,far:-Infinity},Infinity,true),undefined);
});
