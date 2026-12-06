import assert from 'node:assert/strict';
import {test} from 'node:test';
import {auInSceneUnits,orbitalPeriodHours,orbitalState,planetPosition,orbitBasis,orbitPath,createStellarLight,star} from '../../src/stellar-system.ts';
import {spinAngle} from '../../src/celestial-rotation.ts';

const orbit={semiMajorAxisAu:1,eccentricity:.4,periapsisDegrees:23,epochMeanAnomalyDegrees:42,inclinationDegrees:17,ascendingNodeDegrees:61};
const close=(a,b,t=1e-8)=>assert.ok(Math.abs(a-b)<=t,`${a} != ${b}`);
test('Kepler orbit is periodic and velocity agrees with position derivative',()=>{
  const period=orbitalPeriodHours(orbit,1);
  for(const hours of [-100,0,100,1234]){
    const state=orbitalState(orbit,hours,1),next=planetPosition(orbit,hours+period,1);
    const a=planetPosition(orbit,hours-.01,1),b=planetPosition(orbit,hours+.01,1);
    for(let k=0;k<3;k++){close(state.position[k],next[k],1e-7);close(state.velocity[k],(b[k]-a[k])/.02,1e-5);}
  }
  const circle={...orbit,eccentricity:0};
  close(Math.hypot(...planetPosition(circle,123,1)),auInSceneUnits,1e-7);
});
test('analytic orbit basis reproduces every original relative path point',()=>{
  const step=2*Math.PI/160,offsets=[0];
  for(let i=1;i<32;i++)offsets.push(i*step/32);
  for(let i=1;i<160;i++)offsets.push(i*step);
  for(let i=31;i>0;i--)offsets.push(2*Math.PI-i*step/32);
  for(const e of [0,.1,.4,.8])for(const hours of [-1234,0,1234]){
    const o={...orbit,eccentricity:e},[c,s]=orbitBasis(o,hours,1),path=orbitPath(o,hours,1);
    assert.equal(path.length,offsets.length);
    for(let i=0;i<path.length;i++)for(let k=0;k<3;k++)close(path[i][k],c[k]*(Math.cos(offsets[i])-1)+s[k]*Math.sin(offsets[i]),1e-7);
  }
});
test('stellar spectrum has unit luminance and spin is periodic',()=>{
  const light=createStellarLight();
  assert.ok(light.radius>0&&light.irradiance>0);
  close(light.color.reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0),1);
  const spin=star.photosphere.spin;
  close(spinAngle(spin,0),spinAngle(spin,spin.periodHours));
});
