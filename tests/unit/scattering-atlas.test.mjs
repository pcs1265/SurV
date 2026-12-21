import assert from 'node:assert/strict';
import {test} from 'node:test';
import {scatteringShellRadii,maxScatteringShells,brunetonLookup} from '../../src/bruneton-atmosphere.ts';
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

test('cumulative scattering shares physical coordinates and per-grid footprints',()=>{
 const body=brunetonLookup.split('CumulativeRadiance cumulativeScattering(')[1].split('vec3 diffuseIrradiance(')[0];
 assert.equal((body.match(/scatteringCoordinates\(/g)||[]).length,1);
 assert.equal((body.match(/scatteringFootprint\(/g)||[]).length,2);
 assert.equal((body.match(/lookup4DPlane\(/g)||[]).length,4);
});
