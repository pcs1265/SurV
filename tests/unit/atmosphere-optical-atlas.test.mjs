import test from 'node:test';
import assert from 'node:assert/strict';
import { createHydrostaticProfile,createAtmosphereVolume,addParticlePopulation,cellVolume,
  sampleMedium,integrateMediumRay,visibleAtmosphereSegment } from '../../src/engine/atmosphere/volume.ts';
import { buildOpticalVolumeAtlas,sampleOpticalAtlas } from '../../src/engine/atmosphere/optical-atlas.ts';

const gas={scattering:[1e-5,2e-5,4e-5],absorption:[1e-6,0,0]};
const v=createAtmosphereVolume(createHydrostaticProfile({radiusM:6371000,gravity:9.81,
  temperatureK:288,pressurePa:100000,topPressurePa:100,molarMassKg:.028,levels:24}),4);
const near=(a,b,tol)=>assert.ok(Math.abs(a-b)<=tol*Math.max(1e-30,Math.abs(b)),`${a} != ${b}`);
test('atlas contains every radial boundary and center in strictly increasing order',()=>{
  const a=buildOpticalVolumeAtlas(v,gas,16,9);
  assert.equal(a.depth,49);assert.equal(a.extinction.length,16*9*49*4);
  assert.equal(a.radii[0],0);
  for(let k=1;k<a.depth;k++)assert.ok(a.radii[k]>a.radii[k-1]);
  for(let k=0;k<v.profile.input.levels;k++)
    near(a.radii[2*k+1],(v.profile.centerRadiusM[k]-a.radiusM)/a.radiusM,1e-7);
  assert.ok(a.scattering.every(Number.isFinite));
});
test('radial atlas matches physical coefficients at cell centers and interpolates clear gas',()=>{
  const a=buildOpticalVolumeAtlas(v,gas,16,9);
  for(let k=1;k<23;k++){
    const r=v.profile.centerRadiusM[k],p=[r,0,0];
    const m=sampleMedium(v,gas,p),s=sampleOpticalAtlas(a,p);
    for(let c=0;c<3;c++)near(s.extinction[c],m.extinction[c],1e-6);
    const q=[r+.2*(v.profile.centerRadiusM[k+1]-r),0,0];
    near(sampleOpticalAtlas(a,q).extinction[0],sampleMedium(v,gas,q).extinction[0],.01);
  }
});
test('particle density survives upload reconstruction and longitude wrapping',()=>{
  const w=createAtmosphereVolume(v.profile,4);
  const p=addParticlePopulation(w,{radiusM:1e-5,materialDensity:1000,
    extinctionEfficiency:[2,2,2],singleScatteringAlbedo:[.8,.8,.8]});
  for(let i=0;i<w.cellCount;i++)p.massKg[i]=cellVolume(w,i)*1e-6*(1+.2*w.mesh.points[i%w.mesh.count][2]);
  const a=buildOpticalVolumeAtlas(w,gas,32,17);
  const r=w.profile.centerRadiusM[5],delta=1e-8;
  const left=sampleOpticalAtlas(a,[r*Math.cos(delta),0,-r*Math.sin(delta)]);
  const right=sampleOpticalAtlas(a,[r*Math.cos(delta),0,r*Math.sin(delta)]);
  near(left.extinction[0],right.extinction[0],1e-6);
  assert.ok(right.scattering[0]>sampleOpticalAtlas(buildOpticalVolumeAtlas(v,gas,16,9),[r,0,0]).scattering[0]);
  const north=sampleOpticalAtlas(a,[0,r,0]);
  assert.ok(north.extinction.every(Number.isFinite));
});
test('atlas and exact reference have similar clear-air vertical and grazing transmission',()=>{
  const a=buildOpticalVolumeAtlas(v,gas,16,9),r=a.radiusM,top=v.profile.boundaryRadiusM.at(-1);
  for(const impact of [0,r+(top-r)*.3]){
    const origin=[impact,0,2*top],dir=[0,0,-1],segment=visibleAtmosphereSegment(v,origin,dir);
    const exact=integrateMediumRay(origin,dir,...segment,500,p=>sampleMedium(v,gas,p));
    const approx=integrateMediumRay(origin,dir,...segment,500,p=>sampleOpticalAtlas(a,p));
    for(let c=0;c<3;c++)assert.ok(Math.abs(exact.transmission[c]-approx.transmission[c])<.005);
  }
});
