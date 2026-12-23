import test from 'node:test';
import assert from 'node:assert/strict';
import { createHydrostaticProfile, referenceDensity, createAtmosphereVolume,
  cellVolume, addParticlePopulation, sampleMedium, gasOpticalProperties,
  integrateMediumRay, visibleAtmosphereSegment, volumeFromAtmosphere } from '../../src/engine/atmosphere/volume.ts';
import { referenceLightTransmission, traceReferenceAtmosphere, compositeReferenceRay } from '../../src/engine/atmosphere/reference-renderer.ts';

const input={radiusM:6371000,gravity:9.81,temperatureK:288,pressurePa:101325,
  topPressurePa:100,molarMassKg:.02897,levels:24};
const near=(actual,expected,tolerance=1e-9)=>assert.ok(Math.abs(actual-expected)<=tolerance*Math.max(1e-30,Math.abs(expected)),`${actual} != ${expected}`);
const setup=()=>createAtmosphereVolume(createHydrostaticProfile(input),4);
const vacuum={scattering:[0,0,0],absorption:[0,0,0]};
const total=a=>a.reduce((s,x)=>s+x,0);

test('variable-gravity hydrostatic profile reaches prescribed pressure and balances gravity',()=>{
  const p=createHydrostaticProfile(input);
  const top=p.boundaryRadiusM.at(-1);
  near(referenceDensity(p,top)*p.gasConstant*input.temperatureK,input.topPressurePa);
  const r=p.centerRadiusM[12],dr=1;
  const pressure=x=>referenceDensity(p,x)*p.gasConstant*input.temperatureK;
  near((pressure(r+dr)-pressure(r-dr))/(2*dr),-referenceDensity(p,r)*p.gm/r**2,1e-7);
  const constantGHeight=p.gasConstant*input.temperatureK/input.gravity*Math.log(input.pressurePa/input.topPressurePa);
  assert.ok(top-input.radiusM>constantGHeight);
  assert.throws(()=>createHydrostaticProfile({...input,gravity:.01}),/not reachable/);
});
test('spherical cells tile exact volume and initialized gas mass',()=>{
  const v=setup(),p=v.profile;
  let volume=0;
  for(let i=0;i<v.cellCount;i++) volume+=cellVolume(v,i);
  const a=input.radiusM,b=p.boundaryRadiusM.at(-1);
  near(volume,4*Math.PI*(b-a)*(a*a+a*b+b*b)/3);
  near(total(v.gasMassKg),4*Math.PI*total(p.gasMassPerSteradian));
  assert.throws(()=>createAtmosphereVolume(p,5),/even/);
});
test('gas optical properties normalize composition and resolve wavelength dependence',()=>{
  const a=gasOpticalProperties([{gas:'nitrogen',percent:80},{gas:'methane',percent:20}]);
  const b=gasOpticalProperties([{gas:'nitrogen',percent:4},{gas:'methane',percent:1}]);
  assert.deepEqual(a,b);
  assert.ok(a.scattering[2]>a.scattering[1]&&a.scattering[1]>a.scattering[0]);
  assert.ok(a.absorption[0]>a.absorption[2]);
});
test('particle extinction follows volume mass and is continuous across cube faces',()=>{
  const v=setup(),r=v.profile.centerRadiusM[10];
  const particle=addParticlePopulation(v,{radiusM:1e-5,materialDensity:1000,
    extinctionEfficiency:[2,2,2],singleScatteringAlbedo:[.8,.8,.8]});
  const density=1e-5;
  for(let i=0;i<v.cellCount;i++) particle.massKg[i]=density*cellVolume(v,i);
  const expected=3*2*density/(4*1000*1e-5);
  const a=sampleMedium(v,vacuum,[r/Math.SQRT2,r/Math.SQRT2,0]);
  near(a.extinction[0],expected);
  near(a.scattering[0],expected*.8);
  const delta=1e-7;
  const b=sampleMedium(v,vacuum,[r*Math.cos(Math.PI/4+delta),r*Math.sin(Math.PI/4+delta),0]);
  near(a.extinction[0],b.extinction[0]);
  particle.massKg.fill(0);
  assert.deepEqual(sampleMedium(v,vacuum,[r,0,0]).extinction,[0,0,0]);
});
test('radial sampling resolves independent condensate levels, not a shell opacity',()=>{
  const v=setup(),k=8,n=v.mesh.count;
  const p=addParticlePopulation(v,{radiusM:1e-5,materialDensity:1000,
    extinctionEfficiency:[2,2,2],singleScatteringAlbedo:[1,1,1]});
  for(let i=0;i<n;i++) p.massKg[k*n+i]=cellVolume(v,k*n+i)*1e-5;
  const r=v.profile.centerRadiusM;
  assert.ok(sampleMedium(v,vacuum,[r[k],0,0]).extinction[0]>0);
  near(sampleMedium(v,vacuum,[r[k-2],0,0]).extinction[0],0);
  near(sampleMedium(v,vacuum,[r[k+2],0,0]).extinction[0],0);
});
test('constant medium matches Beer-Lambert and analytic source integral',()=>{
  const m={extinction:[.2,.2,0],scattering:[0,0,0],emission:[.3,.3,.3]};
  const ray=integrateMediumRay([0,0,0],[2,0,0],0,10,1.7,()=>m);
  near(ray.transmission[0],Math.exp(-2));
  near(ray.radiance[0],.3/.2*(1-Math.exp(-2)));
  near(ray.radiance[2],3);
  assert.deepEqual(compositeReferenceRay(ray,[0,0,0]),ray.radiance);
});
test('ray clipping handles orbit, interior, limb, surface and vacuum',()=>{
  const v=setup(),r=input.radiusM,top=v.profile.boundaryRadiusM.at(-1);
  const a=visibleAtmosphereSegment(v,[2*top,0,0],[-1,0,0]);
  near(a[0],top);near(a[1],2*top-r);
  assert.equal(visibleAtmosphereSegment(v,[r,0,0],[-1,0,0]),undefined);
  const interior=visibleAtmosphereSegment(v,[(top+r)/2,0,0],[1,0,0]);
  assert.equal(interior[0],0);near(interior[1],(top-r)/2);
  const b=(top+r)/2,limb=visibleAtmosphereSegment(v,[0,b,2*top],[0,0,-1]);
  near(limb[1]-limb[0],2*Math.sqrt(top**2-b**2));
  assert.equal(visibleAtmosphereSegment(v,[2*top,0,0],[1,0,0]),undefined);
  const empty=traceReferenceAtmosphere(v,vacuum,[2*top,0,0],[-1,0,0],{viewStepM:5000,lightStepM:5000,lights:[]});
  assert.deepEqual(empty.transmission,[1,1,1]);assert.deepEqual(empty.radiance,[0,0,0]);
});
test('direct stellar ray is attenuated by the same medium and blocked by ground',()=>{
  const v=setup(),r=input.radiusM+1000;
  const gas=gasOpticalProperties([{gas:'nitrogen',percent:100}]);
  const night=referenceLightTransmission(v,gas,[r,0,0],[-1,0,0],1000);
  assert.deepEqual(night,[0,0,0]);
  const day=referenceLightTransmission(v,gas,[r,0,0],[1,0,0],1000);
  assert.ok(day[2]>0&&day[2]<day[0]&&day[0]<1);
  const top=v.profile.boundaryRadiusM.at(-1);
  const ray=traceReferenceAtmosphere(v,gas,[2*top,0,0],[-1,0,0],{
    viewStepM:3000,lightStepM:3000,lights:[{direction:[1,0,0],irradiance:[1,1,1]}]});
  assert.ok(ray.radiance.every(x=>x>0&&Number.isFinite(x)));
});
test('catalog adapter consumes physical SI inputs, not layer altitude or opacity',()=>{
  const atmosphere={pressureBar:1,composition:[{gas:'nitrogen',percent:100}],
    optics:{aerosols:{opticalDepth550:0,scaleHeightRatio:1,angstromExponent:0,singleScatteringAlbedo:[1,1,1],asymmetry:[0,0,0]}}};
  const {volume,optical}=volumeFromAtmosphere(atmosphere,6371,9.81,15,100,4,12);
  assert.equal(volume.profile.input.pressurePa,100000);
  assert.equal(volume.profile.input.radiusM,6371000);
  assert.equal(volume.particles.length,0);
  assert.ok(optical.scattering[1]>0);
});
