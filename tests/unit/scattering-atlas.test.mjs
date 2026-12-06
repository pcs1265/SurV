import assert from 'node:assert/strict';
import {test} from 'node:test';
import {scatteringShellRadii,maxScatteringShells} from '../../src/bruneton-atmosphere.ts';
test('production scattering shells preserve opaque boundaries, outer radii, and dynamic cuts',()=>{
 for(const giant of [false,true]){
  const r=scatteringShellRadii(1.08,.008,giant,[1.003,1.003,1.02,1.08]);
  assert.equal(r[0],giant?.96:1);assert.equal(r.at(-1),1.08);
  assert.ok(r.includes(1.003)&&r.includes(1.02));
  assert.ok(r.every((v,i)=>i===0||v>r[i-1]));
  assert.ok(r.length<=maxScatteringShells+1);
 }
 assert.deepEqual(scatteringShellRadii(1,1,false,[]),[]);
 assert.deepEqual(scatteringShellRadii(1.00000001,.01,false,[]),[1,1.00000001]);
});
