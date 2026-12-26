import test from 'node:test';
import assert from 'node:assert/strict';
import { createSceneVolume } from '../../src/engine/atmosphere/scene-volume.ts';
import { planets,surfaceGravity } from '../../src/planets.ts';
import { orionSystem } from '../../src/galaxy.ts';
import { companionsOf } from '../../src/system-simulation.ts';
import { transportInputKey } from '../../src/transport-cache-key.ts';
const body=planets.find(p=>p.id==='selene');
const input={atmosphere:body.atmosphere,radiusKm:body.radiusKm,gravity:surfaceGravity(body),
  temperatureC:body.temperatureC,rotationHours:body.spin.periodHours};
test('scene adapter creates deterministic physical optical snapshot independently of legacy shells',()=>{
  const a=createSceneVolume(input),b=createSceneVolume(input);
  assert.equal(a.radiusM,body.radiusKm*1000);
  assert.equal(a.depth,33);
  assert.ok(a.radii.at(-1)>0);
  assert.deepEqual(a.extinction,b.extinction);
  assert.ok(a.extinction.some(x=>x>0));
  assert.ok(a.extinction.every(Number.isFinite));
  assert.throws(()=>createSceneVolume({...input,topPressureRatio:1}),/scene volume parameters/);
});
test('unbound pressure domain is rejected rather than inventing a cloud shell',()=>{
  assert.throws(()=>createSceneVolume({...input,gravity:1e-9}),/not reachable/);
});
test('volume transport cache retains body orientation despite absence of legacy layers',()=>{
  const uniforms={viewToBody:{value:[1,0,0,0,1,0,0,0,1]},perspective:{value:true}};
  const defines={PLANET_GAS_GIANT:0,ATMOSPHERE_LAYERS:0,SURV_VOLUME_TRANSPORT:1};
  const before=transportInputKey(uniforms,defines);
  uniforms.viewToBody.value=[0,1,0,-1,0,0,0,0,1];
  assert.notEqual(transportInputKey(uniforms,defines),before);
});

test('Nereid and its first moon have physically bounded optical domains',()=>{
  const parent=planets.find(p=>p.id==='nereid');
  const moon=companionsOf(orionSystem,parent).moons.find(p=>p.id==='nereid-moon-1');
  assert.ok(moon);
  for(const body of [parent,moon]){
    const atlas=createSceneVolume({atmosphere:body.atmosphere,radiusKm:body.radiusKm,
      gravity:surfaceGravity(body),temperatureC:body.temperatureC,
      rotationHours:'parent' in body?body.periodHours:body.spin.periodHours});
    assert.ok(atlas.radii.at(-1)>0&&atlas.radii.at(-1)<=1.000001);
    assert.ok(atlas.extinction.some(x=>x>0));
    assert.ok(atlas.extinction.every(Number.isFinite));
  }
});
test('finite pressure domain is shortened rather than rejecting a weakly bound continuum',()=>{
  const atlas=createSceneVolume({...input,gravity:input.gravity*.02});
  assert.ok(atlas.radii.at(-1)>0&&atlas.radii.at(-1)<=1.000001);
});

test('Selene I retains a transparent grazing atmosphere across the former ice shell',async()=>{
  const {sampleNormalizedOpticalAtlas}=await import('../../src/engine/atmosphere/optical-atlas.ts');
  const moon=companionsOf(orionSystem,body).moons[0];
  assert.equal(moon.id,'selene-moon-1');
  assert.ok(moon.appearance.atmosphere.molecules.opticalDepth550>0);
  assert.ok(!moon.appearance.atmosphere.layers.some(l=>l.kind==='cloud'));
  const a=createSceneVolume({...moon,gravity:surfaceGravity(moon),rotationHours:moon.periodHours,
    seed:moon.appearance.seed});
  // Integrate in reference radii along chords in two orthogonal planes.
  const outer=1+a.radii.at(-1);
  assert.ok(outer>1.175);
  for(const b of [1.0001,1.05,1.1,1.175])for(const angle of [0,Math.PI/2,Math.PI,3*Math.PI/2]){
    const half=Math.sqrt(outer**2-b**2),step=2*half/1024;
    const tau=[0,0,0];
    for(let i=0;i<1024;i++){
      const m=sampleNormalizedOpticalAtlas(a,[b*Math.cos(angle),b*Math.sin(angle),(i+.5)*step-half]);
      for(let c=0;c<3;c++)tau[c]+=m.extinction[c]*step;
    }
    assert.ok(tau.every(t=>t>0 && t<(b>=1.175?1e-5:.01)),String(tau));
  }
});
