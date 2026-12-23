import test from 'node:test';
import assert from 'node:assert/strict';
import { createHydrostaticProfile,createAtmosphereVolume,addParticlePopulation,cellVolume } from '../../src/engine/atmosphere/volume.ts';
import { buildOpticalVolumeAtlas } from '../../src/engine/atmosphere/optical-atlas.ts';
import { buildLightingVolume,cachedDirectLight,cachedDiffuseSource,validateLightingVolume,validateLightingDirection } from '../../src/engine/atmosphere/lighting-volume.ts';
const near=(a,b,tol=1e-6)=>assert.ok(Math.abs(a-b)<tol,`${a} != ${b}`);
function fixture(scattering=1){
  const radiusM=10000,g=100,t=100,m=.028,R=8.314462618,binding=g*radiusM*m/(R*t);
  const profile=createHydrostaticProfile({radiusM,gravity:g,temperatureK:t,pressurePa:1000,
    topPressurePa:1000*Math.exp(-binding*.2/1.2),molarMassKg:m,levels:4});
  const v=createAtmosphereVolume(profile,4);
  const p=addParticlePopulation(v,{radiusM:1e-5,materialDensity:1000,extinctionEfficiency:[1,2,4],
    singleScatteringAlbedo:[scattering,scattering,scattering]});
  for(let i=0;i<v.cellCount;i++)p.massKg[i]=cellVolume(v,i)*2*4*1000*1e-5/(3*radiusM);
  return buildOpticalVolumeAtlas(v,{scattering:[0,0,0],absorption:[0,0,0]},8,5);
}
const options={width:8,height:5,lightSteps:12,scatterSteps:8};
test('direct cache matches analytic constant extinction along radial ray and exact body shadow',()=>{
  const a=fixture(),c=buildLightingVolume(a,[1,0,0],{...options,orders:1});
  const r=1+a.radii[3],top=1+a.radii.at(-1),day=cachedDirectLight(c,[r,0,0]);
  for(let j=0;j<3;j++)near(day[j],Math.exp(-2*2**j*(top-r)));
  assert.deepEqual(cachedDirectLight(c,[-r,0,0]),[0,0,0]);
  assert.ok(c.direct.every(x=>x>=0&&x<=1));
  assert.ok(c.diffuseSource.every(x=>x===0));
});
test('higher orders add nonnegative diffuse source without changing direct extinction',()=>{
  const a=fixture(),sun=[1,0,0],one=buildLightingVolume(a,sun,{...options,orders:1});
  const two=buildLightingVolume(a,sun,{...options,orders:2});
  const three=buildLightingVolume(a,sun,{...options,orders:3});
  assert.deepEqual(one.direct,two.direct);assert.deepEqual(two.direct,three.direct);
  assert.ok(two.diffuseSource.some(x=>x>0));
  assert.ok(three.diffuseSource.every((x,i)=>Number.isFinite(x)&&x>=two.diffuseSource[i]));
  assert.ok(three.diffuseSource.some((x,i)=>x>two.diffuseSource[i]));
  const r=1+a.radii[3];
  assert.ok(cachedDiffuseSource(two,[r,0,0]).every(x=>x>0));
  assert.ok(cachedDiffuseSource(two,[0,0,r]).some(x=>x>0));
});
test('purely absorbing medium does not manufacture diffuse light',()=>{
  const a=fixture(0),c=buildLightingVolume(a,[1,0,0],{...options,orders:3});
  assert.ok(c.diffuseSource.every(x=>x===0));assert.ok(c.direct.some(x=>x>0&&x<1));
});
test('cache identity and light direction prevent accidental stale reuse',()=>{
  const a=fixture(),c=buildLightingVolume(a,[2,0,0],{...options,orders:1});
  validateLightingVolume(a,c);validateLightingDirection(c,[1,0,0]);
  assert.throws(()=>validateLightingVolume(fixture(),c),/snapshot/);
  assert.throws(()=>validateLightingDirection(c,[0,0,1]),/rebuild/);
  assert.throws(()=>buildLightingVolume(a,[0,0,0]),/direction/);
  assert.throws(()=>buildLightingVolume(a,[1,0,0],{orders:4}),/budget/);
});
