import test from 'node:test';
import assert from 'node:assert/strict';
import { planets,planetAppearance } from '../../src/planets.ts';
import { createVortexField } from '../../src/atmospheric-vortices.ts';
import { layerDrift,moveCloudStrata,applyCloudStrata,separateCloudStrata } from '../../src/engine/atmosphere/cloud-strata.ts';
import { traceSpectrum } from '../../src/engine/atmosphere/trace-absorber.ts';

const {physical,seed}=planetAppearance(planets.find(p=>p.id==='nereid'));
const at=createVortexField(physical,seed,24);
const w=64,h=33,n=w*h;
const radii=new Float32Array([0,.001,.002]);
const scatter=Float32Array.from({length:n*3},(_,i)=>1+.6*Math.sin(6*Math.PI*(i%w)/w)*Math.sin(Math.PI*Math.floor(i%n/w)/(h-1)));
const source={scatter,trace:Float32Array.from(scatter,x=>.25*x),radii,scaleHeight:.001};

test('clouds and pigment share parcel paths and preserve each radial integral',()=>{
  const sample=t=>moveCloudStrata(source,w,h,at(t),layerDrift(physical,t));
  const frame=sample(86400);
  const total=(data,k)=>data.slice(k*n,k*n+n).reduce((s,x,i)=>s+x*Math.sin(Math.PI*Math.floor(i/w)/(h-1)),0);
  for(let k=0;k<3;k++){
    for(const name of ['trace','scatter']){
      const original=total(source[name],k);
      assert.ok(Math.abs(total(frame[name],k)-original)<original*1e-7);
      assert.ok(frame[name].every(x=>x>=0&&Number.isFinite(x)));
      for(const j of [0,h-1])assert.equal(new Set(frame[name].slice(k*n+j*w,k*n+j*w+w)).size,1);
    }
  }
  assert.ok(frame.scatter.every((x,i)=>frame.trace[i]===.25*x));
  assert.notDeepEqual(frame.scatter.slice(0,n),frame.scatter.slice(n,n*2));
  sample(5e7);
  assert.deepEqual(frame,sample(86400));
  const empty=moveCloudStrata({...source,scatter:new Float32Array(n*3),trace:undefined},w,h,at(0),layerDrift(physical,0));
  assert.equal(empty.trace,undefined);
  assert.ok(empty.columns.every(x=>x===0));
});

test('optical updates leave molecular fields fixed and restore exact previous frame after seeking',()=>{
  const field=()=>new Float32Array(n*3*4);
  const atlas={width:w,height:h,depth:3,radii,extinction:field(),scattering:field(),particleMoment:field(),rayleighScattering:field()};
  for(let i=0;i<n*3;i++)for(let c=0;c<3;c++){
    atlas.rayleighScattering[i*4+c]=.01*(c+1);
    atlas.scattering[i*4+c]=atlas.rayleighScattering[i*4+c]+scatter[i];
    atlas.extinction[i*4+c]=.2+scatter[i]+source.trace[i]*traceSpectrum[c];
  }
  const gas=atlas.rayleighScattering.slice();
  const strata=separateCloudStrata(atlas,.001,source.trace);
  const update=t=>applyCloudStrata(atlas,moveCloudStrata(strata,w,h,at(t),layerDrift(physical,t)));
  update(0);
  const first=atlas.extinction.slice(),columns=atlas.verticalColumns.slice();
  update(86400);
  assert.notDeepEqual(columns,atlas.verticalColumns);
  assert.notDeepEqual(first,atlas.extinction);
  assert.ok(atlas.extinction.every((x,i)=>x>=atlas.scattering[i]));
  update(0);
  assert.deepEqual(first,atlas.extinction);
  assert.deepEqual(columns,atlas.verticalColumns);
  assert.deepEqual(gas,atlas.rayleighScattering);
});

test('storm footprint grows and contracts within one generation',()=>{
  const storm=at(0)[0];
  const size=f=>at(storm.birth+storm.lifetime*f).find(v=>v.slot===storm.slot&&v.generation===storm.generation).extent;
  assert.ok(size(.03)<size(.45)&&size(.95)<size(.45));
});
