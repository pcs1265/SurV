import test from 'node:test';
import assert from 'node:assert/strict';
import { rayleighPhase,henyeyGreensteinPhase,phaseWeightedScattering } from '../../src/engine/atmosphere/phase-functions.ts';
import { createHydrostaticProfile,createAtmosphereVolume,addParticlePopulation,cellVolume,sampleMedium } from '../../src/engine/atmosphere/volume.ts';
import { buildOpticalVolumeAtlas,sampleOpticalAtlas } from '../../src/engine/atmosphere/optical-atlas.ts';
const near=(a,b,tol=1e-8)=>assert.ok(Math.abs(a-b)<=tol*Math.max(1e-30,Math.abs(b)),`${a} != ${b}`);
test('phase functions integrate to unit solid-angle probability and preserve first HG moment',()=>{
  const n=100000,dmu=2/n;
  for(const g of [-.8,0,.75,.95]){
    let integral=0,moment=0;
    for(let i=0;i<n;i++){
      const mu=-1+(i+.5)*dmu,p=henyeyGreensteinPhase(mu,g)*2*Math.PI*dmu;
      integral+=p;moment+=p*mu;
    }
    near(integral,1,5e-5);
    assert.ok(Math.abs(moment-g)<5e-5);
  }
  let total=0;
  for(let i=0;i<n;i++)total+=rayleighPhase(-1+(i+.5)*dmu)*2*Math.PI*dmu;
  near(total,1);
  near(rayleighPhase(1),rayleighPhase(-1));
  near(rayleighPhase(1)/rayleighPhase(0),2);
});
test('positive asymmetry favors forward scattering; molecular and particle terms are additive',()=>{
  const m={extinction:[5,6,7],scattering:[3,4,5],rayleighScattering:[1,2,3],particleMoment:[1.5,1.5,1.5],emission:[0,0,0]};
  const forward=phaseWeightedScattering(m,1),back=phaseWeightedScattering(m,-1);
  assert.ok(forward.every((x,i)=>x>back[i]));
  near(forward[0],rayleighPhase(1)+2*henyeyGreensteinPhase(1,.75));
  near(phaseWeightedScattering({extinction:[1,1,1],scattering:[1,1,1],emission:[0,0,0]},0)[0],1/(4*Math.PI));
});
test('species moments survive physical sampling and atlas interpolation',()=>{
  const profile=createHydrostaticProfile({radiusM:6371000,gravity:9.81,temperatureK:288,
    pressurePa:100000,topPressurePa:1000,molarMassKg:.028,levels:8});
  const v=createAtmosphereVolume(profile,4),gas={scattering:[1e-5,2e-5,3e-5],absorption:[0,0,0]};
  const p=addParticlePopulation(v,{radiusM:1e-5,materialDensity:1000,extinctionEfficiency:[2,2,2],
    singleScatteringAlbedo:[.8,.8,.8],asymmetry:[.5,.75,.9]});
  for(let i=0;i<v.cellCount;i++)p.massKg[i]=cellVolume(v,i)*1e-6;
  const x=[profile.centerRadiusM[4],0,0],m=sampleMedium(v,gas,x);
  const a=sampleOpticalAtlas(buildOpticalVolumeAtlas(v,gas,16,9),x);
  for(let c=0;c<3;c++){
    near(m.particleMoment[c]/(m.scattering[c]-m.rayleighScattering[c]),p.asymmetry[c]);
    near(a.particleMoment[c],m.particleMoment[c],1e-6);
    near(a.rayleighScattering[c],m.rayleighScattering[c],1e-6);
  }
  assert.throws(()=>addParticlePopulation(v,{radiusM:1e-5,materialDensity:1000,extinctionEfficiency:[2,2,2],
    singleScatteringAlbedo:[1,1,1],asymmetry:[1,0,0]}),/particle optics/);
});
