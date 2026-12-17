import test from 'node:test';
import assert from 'node:assert/strict';
import { gasThermodynamics, verticalProfile, moistLapse, saturationMassFraction, cloudPhaseStep, diagnosticWind } from '../../src/cloud-physics.ts';
import { makeCloudTransport, transportCloudFields } from '../../src/cloud-transport.ts';
import { createCloudField } from '../../src/cloud-field.ts';
import { condensateClouds } from '../../src/cloud-climate.ts';
import { atmosphereOptics } from '../../src/atmosphere.ts';
import { planets, planetAppearance, surfaceGravity } from '../../src/planets.ts';

test('gas thermodynamics and hydrostatic lapse vary continuously with composition', () => {
  const mix = percent => gasThermodynamics([{gas:'hydrogen',percent},{gas:'nitrogen',percent:100-percent}]);
  assert.ok(Math.abs(mix(49.99).kappa-mix(50.01).kappa)<.001);
  assert.ok(mix(80).gasConstant > mix(20).gasConstant);
  const dry = verticalProfile(300,1,.28,1);
  const upper = verticalProfile(300,1,.28,8);
  assert.ok(dry.temperature<300 && upper.pressure<dry.pressure && upper.temperature<=dry.temperature);
  assert.ok(moistLapse(.28,290,287,1004,'water',.02,1)<.28);
  assert.ok(saturationMassFraction('water',300,1,29)>saturationMassFraction('water',270,1,29));
});
test('local phase exchange conserves vapor plus condensate plus fallout', () => {
  for(const vapor of [0,.1,1,2])for(const cloud of [0,.2,1])for(const saturation of [.01,.5,3]){
    const a=cloudPhaseStep(vapor,cloud,saturation,.7,.5,.12);
    assert.ok(a.vapor>=0&&a.condensed>=0&&a.precipitation>=0);
    assert.ok(Math.abs(a.vapor+a.condensed+a.precipitation-vapor-cloud)<1e-12);
    assert.ok(vapor>=saturation ? a.transfer>=0 : a.transfer<=0);
  }
});
test('rotation deflects pressure-gradient wind without a threshold',()=>{
  const slow=diagnosticWind(.001,0,.6,100,1e-5,1000);
  const fast=diagnosticWind(.001,0,.6,10,1e-5,1000);
  const south=diagnosticWind(.001,0,-.6,10,1e-5,1000);
  assert.ok(Math.abs(fast[1]/fast[0])>Math.abs(slow[1]/slow[0]));
  assert.equal(fast[0],south[0]);assert.equal(fast[1],-south[1]);
  assert.equal(diagnosticWind(1,0,0,24,1e-5,20)[0],20);
});
test('spherical transport conserves area-weighted tracer mass and is positive under CFL limiting',()=>{
  const w=24,h=13,n=w*h, east=Float64Array.from({length:n},(_,i)=>250*Math.sin(i*.7));
  const north=Float64Array.from({length:n},(_,i)=>180*Math.cos(i*.13));
  const t=makeCloudTransport(w,h,east,north,6371000,1125);
  const fields=[0,1,2].map(k=>Float64Array.from({length:n},(_,i)=>.2+Math.sin(i+k)**2));
  const out=fields.map(()=>new Float64Array(n));
  transportCloudFields(t,...fields,...out);
  const mass=a=>a.reduce((sum,v,i)=>sum+v*t.area[i],0);
  for(let i=0;i<3;i++){
    assert.ok(out[i].every(v=>v>=-1e-12));
    assert.ok(Math.abs(mass(out[i])-mass(fields[i]))<1e-10);
  }
  assert.ok(Math.abs(t.area.reduce((a,b)=>a+b,0)-4*Math.PI)<1e-12);
});
test('catalog cloud layers carry continuous physical inputs, not circulation categories',()=>{
  let count=0;
  for(const p of planets){
    const appearance=planetAppearance(p);
    for(const layer of appearance.atmosphere.layers.filter(l=>l.kind==='cloud')){
      count++;
      assert.ok(!('circulation' in layer));
      assert.ok(layer.physics.temperatureK>0 && layer.physics.pressureBar>0);
      assert.equal(layer.physics.rotationHours,p.spin.periodHours);
      assert.equal(layer.physics.gravity,surfaceGravity(p));
      assert.ok(layer.physics.opticalDepth>0&&layer.physics.particleRadiusM>0);
      assert.ok(layer.opacity>0&&layer.opacity<=1);
    }
  }
  assert.ok(count>0);
  const p=planets[0], optics=atmosphereOptics(p.atmosphere,surfaceGravity(p),p.temperatureC,p.radiusKm);
  assert.deepEqual(condensateClouds({...p.atmosphere,composition:[{gas:'nitrogen',percent:100}]},p.temperatureC,optics,
    {gravity:surfaceGravity(p),radiusKm:p.radiusKm,rotationHours:p.spin.periodHours}),[]);
});
test('single cloud field is deterministic, evolves, and responds to rotation',()=>{
  const p=planets[0], appearance=planetAppearance(p), layer=appearance.atmosphere.layers.find(l=>l.kind==='cloud');
  assert.ok(layer);
  function render(physical=layer.physics,steps=24){
    const w=64,h=32,field=createCloudField({...layer,physics:physical},42,appearance,w,h),data=new Uint8Array(w*h*4);
    for(let i=0;i<steps;i++)field.step(i-steps);
    field.write(data,0,1);return data;
  }
  const a=render(), b=render();
  assert.deepEqual(a,b);assert.ok(a.some((v,i)=>i%4===0&&v>0));
  assert.notDeepEqual(a,render(layer.physics,31));
  assert.notDeepEqual(a,render({...layer.physics,rotationHours:6}));
});
