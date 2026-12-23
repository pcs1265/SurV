import test from 'node:test';
import assert from 'node:assert/strict';
import { createHydrostaticProfile, referenceDensity, referenceTemperature, volumeFromAtmosphere } from '../../src/engine/atmosphere/volume.ts';
import { createAtmosphericState, cellThermodynamics, addCellHeat, atmosphericBudget } from '../../src/engine/atmosphere/dynamics.ts';
import { createCirculation, updateCirculationWind, relaxRadiativeTemperature, advanceCirculation } from '../../src/engine/atmosphere/circulation.ts';

const near=(a,b,tol=1e-9)=>assert.ok(Math.abs(a-b)<=tol*Math.max(1,Math.abs(b)),`${a} != ${b}`);
const input={radiusM:6371000,gravity:9.81,temperatureK:300,pressurePa:100000,
  topPressurePa:100,molarMassKg:.02801,levels:24};
const options={lapseExponent:.20,minimumTemperatureK:180};
function setup(rotationHours=24){
  const composition=[{gas:'nitrogen',percent:100}];
  const atmosphere={pressureBar:1,composition,optics:{aerosols:{opticalDepth550:0,scaleHeightRatio:1,
    angstromExponent:0,singleScatteringAlbedo:[1,1,1],asymmetry:[0,0,0]}}};
  const {volume}=volumeFromAtmosphere(atmosphere,6371,9.81,26.85,100,4,12,options);
  const state=createAtmosphericState(volume,composition);
  return createCirculation(state,{rotationHours,maxStepSeconds:30});
}
test('non-isothermal profile obeys variable-gravity hydrostatics and reaches requested top pressure',()=>{
  const p=createHydrostaticProfile({...input,...options});
  const iso=createHydrostaticProfile(input);
  const top=p.boundaryRadiusM.at(-1);
  assert.ok(top<iso.boundaryRadiusM.at(-1));
  near(referenceTemperature(p,input.radiusM),300);
  near(referenceTemperature(p,top),180);
  const pressure=r=>referenceDensity(p,r)*p.gasConstant*referenceTemperature(p,r);
  near(pressure(top),input.topPressurePa);
  for(const k of [3,18]){
    const r=p.centerRadiusM[k],dr=.25;
    const derivative=(pressure(r+dr)-pressure(r-dr))/(2*dr);
    near(derivative,-referenceDensity(p,r)*p.gm/r**2,1e-7);
  }
  assert.ok(p.cellTemperatureK[0]>p.cellTemperatureK[12]);
  near(p.cellTemperatureK.at(-1),180);
  assert.throws(()=>createHydrostaticProfile({...input,lapseExponent:-.1}),/thermal profile/);
});
test('mass-weighted non-isothermal temperature initializes state sensible energy',()=>{
  const c=setup(),v=c.state.volume,n=v.mesh.count;
  for(let k=0;k<v.profile.input.levels;k++)
    near(cellThermodynamics(c.state,k*n).temperatureK,v.profile.cellTemperatureK[k]);
});
test('unforced reference atmosphere remains at rest with no spurious vertical pressure force',()=>{
  const c=setup(),before=atmosphericBudget(c.state);
  assert.ok(advanceCirculation(c,20)>0);
  assert.ok(c.eastMps.every(x=>x===0)&&c.northMps.every(x=>x===0));
  assert.ok(c.radialMps.every(x=>x===0));
  near(atmosphericBudget(c.state).energyJ,before.energyJ);
  near(c.state.timeSeconds,20);
});
test('heated lower cell drives horizontal winds and upward radial flow',()=>{
  const c=setup(),n=c.state.volume.mesh.count;
  const t=cellThermodynamics(c.state,0);
  addCellHeat(c.state,0,10*t.heatCapacityJPerK);
  const flow=updateCirculationWind(c,10);
  assert.ok(flow.edgeMps.some(x=>Math.abs(x)>1e-10));
  assert.ok(flow.radialMps[n]>0);
  assert.ok(flow.radialMps.subarray(0,n).every(x=>x===0));
  assert.ok(flow.radialMps.subarray(-n).every(x=>x===0));
  assert.ok(c.eastMps.every((x,i)=>Math.hypot(x,c.northMps[i])<=c.options.maxHorizontalMps*(1+1e-12)));
});
test('rotation rate changes the response to an identical pressure perturbation',()=>{
  const a=setup(8),b=setup(80);
  for(const c of [a,b]){
    addCellHeat(c.state,0,20*cellThermodynamics(c.state,0).heatCapacityJPerK);
    updateCirculationWind(c,600);
  }
  assert.ok(a.eastMps.some((x,i)=>Math.abs(x-b.eastMps[i])>1e-7)||
    a.northMps.some((x,i)=>Math.abs(x-b.northMps[i])>1e-7));
});
test('prescribed thermal relaxation tracks external heat without altering gas mass',()=>{
  const c=setup(),before=atmosphericBudget(c.state),v=c.state.volume;
  relaxRadiativeTemperature(c,60,60,(_d,_r,t)=>t+5);
  near(cellThermodynamics(c.state,0).temperatureK,v.profile.cellTemperatureK[0]+5*(1-Math.exp(-1)));
  const after=atmosphericBudget(c.state);
  near(after.energyJ,before.energyJ+c.externalHeatJ);
  near(after.speciesKg.nitrogen,before.speciesKg.nitrogen);
});
test('autonomous forced flow is deterministic and conserves mass and reduced energy budget',()=>{
  const a=setup(),b=setup(),before=atmosphericBudget(a.state);
  const forcing={timescaleSeconds:120,target:(d,_r,t)=>t+8*d[0]};
  for(const c of [a,b]) advanceCirculation(c,60,forcing);
  assert.ok(a.edgeMps.some(x=>Math.abs(x)>1e-10));
  assert.deepEqual(a.eastMps,b.eastMps);
  assert.deepEqual(a.state.sensibleJ,b.state.sensibleJ);
  const after=atmosphericBudget(a.state);
  near(after.speciesKg.nitrogen,before.speciesKg.nitrogen);
  near(after.energyJ,before.energyJ+a.externalHeatJ);
});
