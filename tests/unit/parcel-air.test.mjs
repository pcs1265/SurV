import test from 'node:test';
import assert from 'node:assert/strict';
import { planets } from '../../src/planets.ts';
import { catalogAtmosphere } from '../../src/engine/atmosphere/catalog-atmosphere.ts';
import { createSceneVolume } from '../../src/engine/atmosphere/scene-volume.ts';
import { airFields,incidentFlux,pigmentFraction } from '../../src/engine/atmosphere/parcel-air.ts';
import { createVortexField } from '../../src/atmospheric-vortices.ts';
import { layerDrift,moveCloudStrata,transportShells } from '../../src/engine/atmosphere/cloud-strata.ts';

test('pigment approaches the illuminated steady state with thermal loss',()=>{
  assert.equal(pigmentFraction(0,0,160,160),1);
  assert.equal(pigmentFraction(1e7,1,160,160),1);
  assert.ok(pigmentFraction(86400,1,130,160)>1);
  assert.ok(pigmentFraction(86400,1,180,160)<1);
  assert.ok(pigmentFraction(86400,0,160,160)<.4);
  for(const t of [0,1,1e6,1e12])for(const temp of [1,90,400,5000]){
    const f=pigmentFraction(t,4,temp,160);
    assert.ok(f>=0&&f<=2);
  }
});

test('locked illumination follows longitude and annual illumination follows obliquity',()=>{
  const locked=incidentFlux({climate:{substellar:[1,0,0]}},8,5);
  assert.equal(locked[16],4);
  assert.equal(locked[20],0);
  const low=incidentFlux({climate:{},obliquityDegrees:0},8,5);
  const high=incidentFlux({climate:{},obliquityDegrees:90},8,5);
  assert.ok(low[0]<low[16]&&high[0]>high[16]);
  assert.equal(low[0],low[39]);
});

for(const id of ['selene','nereid']){
  test(id+' transports atmospheric inventories at every height and replays molecular optics',()=>{
    const {environment,appearance}=catalogAtmosphere(planets.find(p=>p.id===id));
    const {physical,seed}=appearance;
    const atlas=createSceneVolume({...environment,appearance});
    const {width:w,height:h,depth,motion}=atlas,n=w*h;
    const {strata,resolution}=motion;
    const at=createVortexField(physical,seed,resolution);
    const original=airFields(strata.air);
    const moved=transportShells(original,w,h,strata.radii,strata.scaleHeight,at(86400),layerDrift(physical,86400));
    function sum(field,k){
      let total=0;
      for(let j=1;j<h-1;j++)for(let i=0;i<w;i++)total+=field[(k*h+j)*w+i]*Math.sin(Math.PI*j/(h-1));
      return total;
    }
    for(let q=0;q<original.length;q++){
      assert.ok(moved[q].every(x=>Number.isFinite(x)&&x>=0));
      for(let k=0;k<depth;k++){
        const expected=sum(original[q],k);
        assert.ok(Math.abs(sum(moved[q],k)-expected)<=1e-7*Math.max(1e-30,expected));
      }
    }
    assert.ok(moved.at(-2).some((x,i)=>x!==strata.air.sensible[i]));
    assert.equal(moved[0].length,n*depth);
    const sample=t=>moveCloudStrata(strata,w,h,at(t),layerDrift(physical,t),t);
    const frame=sample(86400);
    assert.ok(frame.molecular.scattering.some((x,i)=>x!==atlas.rayleighScattering[Math.floor(i/3)*4+i%3]));
    assert.ok(frame.molecular.extinction.every((x,i)=>x>=frame.molecular.scattering[i]));
    if(id==='nereid'){
      const passive=moveCloudStrata(strata,w,h,at(86400),layerDrift(physical,86400),0);
      assert.ok(frame.trace.some((value,i)=>value!==passive.trace[i]));
    }else assert.equal(frame.trace,undefined);
    const reset=sample(0);
    assert.ok(reset.molecular.scattering.every((x,i)=>x===atlas.rayleighScattering[Math.floor(i/3)*4+i%3]));
  });
}
