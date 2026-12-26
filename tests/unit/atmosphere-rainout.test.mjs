import test from 'node:test';
import assert from 'node:assert/strict';
import { planets,surfaceGravity } from '../../src/planets.ts';
import { volumeFromAtmosphere,cellVolume } from '../../src/engine/atmosphere/volume.ts';
import { createAtmosphericState,equilibrateCondensates,atmosphericBudget,cellThermodynamics } from '../../src/engine/atmosphere/dynamics.ts';
import { initializeRainoutColumns } from '../../src/engine/atmosphere/rainout-initialization.ts';
const selene=planets.find(p=>p.id==='selene');
function setup(){
  const {volume}=volumeFromAtmosphere(selene.atmosphere,selene.radiusKm,surfaceGravity(selene),selene.temperatureC,
    selene.atmosphere.pressureBar*100,8,16,{lapseExponent:.18,minimumTemperatureK:(selene.temperatureC+273.15)*.55});
  return createAtmosphericState(volume,selene.atmosphere.composition);
}
// Column optical depth from the actual per-cell particle inventory and
// particle extinction coefficient. No rendered alpha or opacity caps.
function depths(state){
  const {volume:v}=state,n=v.mesh.count,depth=new Float64Array(n);
  for(const c of state.condensates)for(let i=0;i<v.cellCount;i++){
    const k=Math.floor(i/n),dz=v.profile.boundaryRadiusM[k+1]-v.profile.boundaryRadiusM[k];
    depth[i%n]+=3*c.particles.extinctionEfficiency[1]*c.particles.massKg[i]*dz/
      (4*c.particles.materialDensity*c.particles.radiusM*cellVolume(v,i));
  }
  return depth;
}
test('Selene: quantify the whole-column condensate regression before and after rainout',()=>{
  const old=setup(),next=setup(),before=atmosphericBudget(next);
  const initialTemperature=Float64Array.from(next.sensibleJ,(_,i)=>cellThermodynamics(next,i).temperatureK);
  equilibrateCondensates(old,1);
  initializeRainoutColumns(next);
  const a=depths(old),b=depths(next),mean=x=>x.reduce((s,v)=>s+v,0)/x.length;
  console.log('Selene condensate vertical optical depth: previous='+mean(a)+' rainout='+mean(b));
  assert.ok(mean(a)>10,'original initialization should reproduce the opaque column');
  assert.ok(mean(b)<mean(a)*.2,'rainout should remove most spurious suspended mass');
  assert.ok(mean(b)>0,'rainout should not erase all suspended condensate');
  const after=atmosphericBudget(next);
  for(const gas of Object.keys(before.speciesKg))
    assert.ok(Math.abs(after.speciesKg[gas]/before.speciesKg[gas]-1)<1e-10,gas+' mass not conserved');
  for(let i=0;i<next.volume.cellCount;i++)
    assert.ok(Math.abs(cellThermodynamics(next,i).temperatureK-initialTemperature[i])<1e-8);
  assert.throws(()=>initializeRainoutColumns(next),/fresh atmosphere/);
});
