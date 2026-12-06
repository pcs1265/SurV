import assert from 'node:assert/strict';
import {test} from 'node:test';
import {scatteringSlopeAt,scatteringSlopeCoordinate,scatteringImpactAt,scatteringImpactCoordinate} from '../../src/scattering-atlas.ts';
test('scattering angular mapping is invertible and resolves near-backlight slopes',()=>{
 for(let i=0;i<=10000;i++){
  const u=i/10000,s=scatteringSlopeAt(u);
  assert.ok(Math.abs(scatteringSlopeCoordinate(s)-u)<1e-9);
  if(i)assert.ok(s>=scatteringSlopeAt((i-1)/10000));
 }
 assert.equal(scatteringSlopeAt(0),-1);
 assert.equal(scatteringSlopeAt(.5),0);
 assert.equal(scatteringSlopeAt(1),1);
 assert.ok(scatteringSlopeAt(1/32)+1<.004);
});

test('non-grazing impact grid resolves the disk center and preserves tangent endpoints',()=>{
 for(let i=0;i<=10000;i++){
  const u=i/10000,r=scatteringImpactAt(u);
  assert.ok(Math.abs(scatteringImpactCoordinate(r)-u)<1e-8);
  if(i)assert.ok(r>=scatteringImpactAt((i-1)/10000));
 }
 assert.equal(scatteringImpactAt(0),0);
 assert.equal(scatteringImpactAt(1),1);
 assert.ok(scatteringImpactAt(1/23)<.09);
 assert.ok(1-scatteringImpactAt(22/23)<.002);
});
