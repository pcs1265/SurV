import test from 'node:test';
import assert from 'node:assert/strict';
import { gasThermodynamics, verticalProfile, moistLapse, saturationMassFraction, cloudPhaseStep, diagnosticWind, advanceCloudWind, cloudCellOpacity, cloudCellReflectance } from '../../src/cloud-physics.ts';
import { makeCloudTransport, updateCloudTransport, transportCloudFields } from '../../src/cloud-transport.ts';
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


test('linear wind integration is stable, rotational and relaxes toward force balance',()=>{
  const start=[12,-7], dt=1800;
  const after=advanceCloudWind(...start,0,0,.8,8,.00002,dt,1000);
  assert.ok(Math.abs(Math.hypot(...after)-Math.hypot(...start)*Math.exp(-.00002*dt))<1e-12);
  const eq=diagnosticWind(.002,-.001,.5,12,.0001,1000);
  const relaxed=advanceCloudWind(0,0,.002,-.001,.5,12,.0001,1e6,1000);
  assert.ok(Math.hypot(eq[0]-relaxed[0],eq[1]-relaxed[1])<1e-10);
  assert.ok(Math.hypot(...advanceCloudWind(0,0,1,1,0,2,.0001,10000,20))<=20+1e-12);
});
test('moving wind reuses mesh geometry while preserving tracer mass',()=>{
  const w=8,h=5,n=w*h, east=new Float64Array(n).fill(12), north=new Float64Array(n).fill(-8);
  const t=makeCloudTransport(w,h,east,north,6371000,1125);
  const before=t.fraction.slice(), area=t.area;
  east.fill(-70);north.fill(31);
  updateCloudTransport(t,east,north,1125);
  assert.equal(t.area,area);assert.notDeepEqual(t.fraction,before);
  const fields=[0,1,2].map(k=>Float64Array.from({length:n},(_,i)=>.1+Math.sin(i+k)**2));
  const out=fields.map(()=>new Float64Array(n));
  transportCloudFields(t,...fields,...out);
  const sum=a=>a.reduce((s,v,i)=>s+v*area[i],0);
  for(let k=0;k<3;k++) assert.ok(Math.abs(sum(fields[k])-sum(out[k]))<1e-11);
});
test('subgrid optical opacity remains continuous and avoids opaque sparse cells',()=>{
  assert.equal(cloudCellOpacity(0,100,.1),0);
  const a=cloudCellOpacity(.001,10000,.1);
  assert.ok(a>0&&a<.02);
  assert.ok(cloudCellOpacity(.2,10,.1)>cloudCellOpacity(.1,10,.1));
  assert.ok(cloudCellOpacity(.2,10,.1)>cloudCellOpacity(.2,1,.1));
});
test('cloud replay is canonical across seeks, reverse playback and window boundaries',async()=>{
  const {createCloudTimeline}=await import('../../src/cloud-timeline.ts');
  const p=planets[0], appearance=planetAppearance(p), layer=appearance.atmosphere.layers.find(l=>l.kind==='cloud');
  const w=24,h=13,make=()=>createCloudTimeline(layer,42,appearance,w,h);
  const timeline=make();
  function frame(model,position){const data=new Uint8Array(w*h*4);model.write(data,0,position);return data;}
  for(const pos of [-65.25,-1,0,55.5,59.25,63.99,64,80.5,1000.125,59.25]){
    const direct=frame(make(),pos), played=frame(timeline,pos);
    assert.deepEqual(played,direct);
  }
  const a=frame(timeline,63.9999),b=frame(timeline,64);
  assert.ok(a.every((v,i)=>Math.abs(v-b[i])<=1),'window blend is continuous');
});


test('the whole cloud field accounts for transport, reference exchange and precipitation',()=>{
  const p=planets[0], appearance=planetAppearance(p), layer=appearance.atmosphere.layers.find(l=>l.kind==='cloud');
  const field=createCloudField(layer,43,appearance,32,17);
  for(let tick=-24;tick<100;tick++)field.step(tick);
  const b=field.massBudget();
  assert.ok(b.airborne>0&&b.precipitatedMass>0);
  assert.ok(Math.abs(b.residual)<1e-9*Math.max(1,b.initialMass,Math.abs(b.suppliedMass)));
});
test('cloud dynamics ignores renderer terrain labels for identical physical state',()=>{
  const p=planets[0], appearance=planetAppearance(p), layer=appearance.atmosphere.layers.find(l=>l.kind==='cloud');
  function render(terrain) {
    const model=createCloudField(layer,42,{...appearance,terrain},32,17),data=new Uint8Array(32*17*4);
    for(let i=-24;i<=0;i++)model.step(i);
    model.write(data,0,1);return data;
  }
  const a=render('rock');
  for(const terrain of ['ocean','gas','ice','desert'])assert.deepEqual(render(terrain),a);
  assert.ok(layer.physics.surfaceCoupling>0);
  const giant=planetAppearance(planets[2]).atmosphere.layers.filter(l=>l.kind==='cloud');
  for(const cloud of giant)assert.equal(cloud.physics.surfaceCoupling,0);
});


test('coupled condensation does not overshoot the latent-heat equilibrium',async()=>{
  const {coupledCloudPhase}=await import('../../src/cloud-physics.ts');
  const sat=t=>Math.exp((t-280)/12)*.4;
  for(const [v,c,t] of [[1,.1,280],[.1,1,290],[.4,.2,280]]){
    const a=coupledCloudPhase(v,c,t,sat,35,1,.08);
    assert.ok(Math.abs(a.vapor+a.condensed+a.precipitation-v-c)<1e-12);
    assert.ok(Math.abs(a.temperature-t-35*a.transfer)<1e-12);
    assert.ok(Math.abs(a.vapor-sat(a.temperature))<.005 || a.condensed===0);
  }
});


test('ascending parcel depletes vapor and selects the optical cloud layer rather than the cold upper atmosphere',async()=>{
  const {liftedCloudColumn,liftedVaporSupply,saturationMassFraction}=await import('../../src/cloud-physics.ts');
  const q=.009*18.015/28.8;
  const a=liftedCloudColumn('water',289.15,.84,28.8,9.2,9000,.223,q,12);
  assert.ok(a&&a.opticalDepth>0);
  assert.ok(a.base<a.representativeHeight&&a.representativeHeight<a.top);
  assert.ok(a.temperature>205&&a.pressure>.12);
  assert.ok(a.condensed>0&&a.condensed<q);
  assert.equal(liftedCloudColumn('water',289.15,.84,28.8,9.2,9000,.223,0,12),undefined);
  const saturation=saturationMassFraction('water',a.temperature,a.pressure,28.8);
  assert.ok(liftedVaporSupply(saturation,q,0)<saturation);
  assert.equal(liftedVaporSupply(saturation,q,1),q);
  assert.ok(liftedVaporSupply(saturation,q,.75)>saturation);
});


test('cold boundary air cannot supply the same vapor as a warm ocean',async()=>{
  const {boundaryVaporAvailable}=await import('../../src/cloud-physics.ts');
  const warm=boundaryVaporAvailable('water',294,.84,28.8,.0056,1);
  const cold=boundaryVaporAvailable('water',238,.84,28.8,.0056,1);
  assert.ok(warm>cold*10);
  assert.ok(warm<=.00700000001);
  assert.equal(boundaryVaporAvailable('water',294,.84,28.8,0,1),0);
});

test('thicker sunlit columns reflect more light without exceeding extinction',()=>{
  for(const scale of [.001,1,100,10000]){
    let previous=0;
    for(const mass of [0,1e-8,.001,.01,.1,1,10]){
      const reflection=cloudCellReflectance(mass,scale,.1);
      assert.ok(reflection>=previous);
      assert.ok(reflection<=cloudCellOpacity(mass,scale,.1));
      previous=reflection;
    }
  }
  assert.equal(cloudCellReflectance(0,100,.1),0);
  assert.ok(cloudCellReflectance(1,100,.1)>.8);
});

test('ammonia condensate follows rising zones in the same circulation as the deep deck', async () => {
  const { jetAt, zonalFlow } = await import('../../src/zonal-flow.ts');
  const appearance = planetAppearance(planets.find(p => p.id === 'nereid'));
  const layer = appearance.atmosphere.layers.find(l => l.condensate === 'ammonia');
  const flow = zonalFlow(appearance.physical);
  const w = 192, h = 97, data = new Uint8Array(w*h*4);
  const field = createCloudField(layer, 42, appearance, w, h);
  for (let tick = -72; tick <= 0; tick++) field.step(tick);
  field.write(data, 0, 1);
  let rising = 0, sinking = 0, up = 0, down = 0;
  for (let row=0; row<h; row++) for (let col=0; col<w; col++) {
    const lat = (row/(h-1)-.5)*Math.PI, lon = 2*Math.PI*col/w, r = Math.cos(lat);
    const { ascent } = jetAt(r*Math.cos(lon), Math.sin(lat), r*Math.sin(lon), appearance.seed, flow);
    const mass = data[4*(row*w+col)] * r;
    if (ascent > .5) { rising += mass; up += r; }
    if (ascent < -.5) { sinking += mass; down += r; }
  }
  assert.ok(rising/up > 2*sinking/down);
  const b = field.massBudget();
  assert.ok(Math.abs(b.residual) < 1e-9*Math.max(1,b.initialMass,Math.abs(b.suppliedMass)));
});

test('rarefied drag limits suspended ice and stays finite in the vacuum limit',async()=>{
  const {particleOptics}=await import('../../src/cloud-physics.ts');
  const ice=pressure=>particleOptics('water',150,pressure,31.6,1.36,1e-10,1000);
  const dense=ice(1),thin=ice(1e-7),vacuum=ice(0);
  assert.equal(dense.particleRadiusM,thin.particleRadiusM);
  assert.ok(dense.settlingMps<thin.settlingMps && thin.settlingMps<=vacuum.settlingMps);
  assert.ok(Number.isFinite(vacuum.settlingMps));
  // Epstein limit for 1 µm ice at 0.01 Pa. In v_settle / v_mix
  // the thermal speed cancels, leaving the particle weight per area.
  const ratio=940*1e-6*1.36/(.01*.01*Math.sqrt(8/Math.PI));
  assert.ok(Math.abs(thin.suspendedFraction-1/(1+ratio))<1e-9);
  assert.ok(dense.suspendedFraction>.99);
  assert.ok(ice(1e-9).suspendedFraction<.01);
  assert.equal(vacuum.opticalDepth,0);
});
