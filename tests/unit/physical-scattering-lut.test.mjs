import assert from 'node:assert/strict';
import {test} from 'node:test';
import {impactRadius,impactCoordinate,integrateClearRay,createSolarLut,bakeScatteringLut,sampleScatteringLut,radiusBounds} from '../shaders/physical-scattering-lut.mjs';

const profile={"outerRadius":1.05,"scaleHeights":[0.009,0.004,0.012],"molecular":[0.06,0.12,0.23],"aerosolExtinction":[0.04,0.05,0.07],"aerosolScattering":[0.03,0.04,0.05],"absorption":[0.01,0.02,0.04],"gasGiant":false,"angularRadius":0.004};
test('physical chord branches are reversible and preserve the opaque boundary',()=>{
  for(const giant of [false,true]){
    const p={...profile,gasGiant:giant};
    const {inner,outer}=radiusBounds(p);
    for(const branch of [0,1])for(let i=0;i<=100;i++){
      const u=i/100,b=impactRadius(p,branch,u);
      assert.ok(Math.abs(impactCoordinate(p,branch,b)-u)<1e-6);
      assert.ok(b>=0&&b<=outer+1e-12);
      assert.ok(branch===0?b<=inner+1e-12:b>=inner-1e-12);
    }
  }
});
test('clear transport conserves vacuum transmission and extinguishes without negative radiance',()=>{
  const zero=[0,0,0],vacuum={...profile,molecular:zero,aerosolExtinction:zero,aerosolScattering:zero,absorption:zero};
  for(const branch of [0,1]){
    const b=impactRadius(vacuum,branch,.65);
    const v=integrateClearRay(vacuum,branch,b,.4,.6,32,()=>[1,1,1]);
    assert.deepEqual([...v],[0,0,0,0,0,0,0,0,0,1,1,1]);
    for(const giant of [false,true]){
      const p={...profile,gasGiant:giant};
      const r=integrateClearRay(p,branch,impactRadius(p,branch,.8),.4,.6,96);
      assert.ok(r.every(x=>Number.isFinite(x)&&x>=0));
      assert.ok(r.slice(9).every(x=>x<=1));
      if(!giant)assert.deepEqual([...r.slice(6,9)],[0,0,0]);
    }
  }
});
test('atlas interpolation approximates independently higher-resolution clear-ray integration',()=>{
  const lut=bakeScatteringLut(profile,{impact:20,slope:17,azimuth:17,steps:64});
  const solar=createSolarLut(profile);
  for(const [branch,u,s,a] of [[0,0.2,0.7,0.3],[0,0.65,0.8,-0.1],[0,0.92,0.6,0.5],[1,0.3,0.5,0.6],[1,0.7,-0.3,0.7],[1,0.91,0.3,-0.4]]){
    const b=impactRadius(profile,branch,u),actual=sampleScatteringLut(lut,branch,b,s,a);
    const expected=integrateClearRay(profile,branch,b,s,a,256,solar);
    assert.ok(actual.every((v,i)=>Math.abs(v-expected[i])<.035),'clear medium interpolation exceeds absolute error budget');
  }
  const outer=profile.outerRadius;
  const edge=sampleScatteringLut(lut,1,outer,.2,.3);
  assert.ok(edge.slice(0,9).every(v=>Math.abs(v)<1e-6));
  assert.ok(edge.slice(9).every(v=>Math.abs(v-1)<1e-6));
});
