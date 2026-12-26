import test from 'node:test';
import assert from 'node:assert/strict';
import { conservativeSlab,buildVerticalOpticalColumns } from '../../src/engine/atmosphere/vertical-columns.ts';
test('two-stream conservative slab closes incident energy at both boundaries',()=>{
  for(const mu of [.12,.2,.5,1])for(const total of [0,.001,.1,1,10,100,1e4]){
    const top=conservativeSlab(total,0,mu),bottom=conservativeSlab(total,total,mu);
    assert.ok(top.down<1e-10);
    assert.ok(bottom.up<1e-10);
    assert.ok(Math.abs(top.up+bottom.down+bottom.direct-mu)<1e-9);
    for(let k=0;k<=10;k++){
      const field=conservativeSlab(total,total*k/10,mu);
      assert.ok(Number.isFinite(field.mean)&&field.mean>=0);
      assert.ok(Math.abs(field.down+field.direct-field.up-(mu-top.up))<1e-8);
    }
  }
});
test('conservative thick cloud reflects most incident light without a brightness multiplier',()=>{
  const top=conservativeSlab(100,0,.7);
  assert.ok(top.up/.7>.95);
  assert.ok(top.up<=.7);
});
test('vertical column separates gas and condensate and retains radial boundary',()=>{
  const a={width:1,height:1,depth:3,radii:new Float32Array([0,.01,.02]),
    extinction:new Float32Array([11,12,13,0,11,12,13,0,11,12,13,0]),
    scattering:new Float32Array([10,10,10,0,10,10,10,0,10,10,10,0]),
    rayleighScattering:new Float32Array([2,2,2,0,2,2,2,0,2,2,2,0])};
  const data=buildVerticalOpticalColumns(a);
  for(const [i,v] of [.06,.08,.1,.16].entries())assert.ok(Math.abs(data[i]-v)<1e-7);
  assert.deepEqual(Array.from(data.slice(8)),[0,0,0,0]);
});
