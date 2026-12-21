import test from 'node:test';
import assert from 'node:assert/strict';
import {selectIdleGpuEvictions} from '../../src/gpu-resource-manager.ts';
test('idle resource eviction respects aggregate byte budget and pins visible entries',()=>{
 const e=(key,bytes,active,lastUsed)=>({key,bytes,active,lastUsed,dispose(){}});
 const entries=[e('active',20,true,0),e('recent',8,false,3),e('old',16,false,1)];
 assert.deepEqual(selectIdleGpuEvictions(entries,28).map(x=>x.key),['old']);
 assert.deepEqual(selectIdleGpuEvictions(entries,1).map(x=>x.key),['old','recent']);
 assert.deepEqual(selectIdleGpuEvictions(entries,44),[]);
});
