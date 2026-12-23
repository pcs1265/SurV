import test from 'node:test';
import assert from 'node:assert/strict';
import { volumeFromAtmosphere, cellVolume, sampleMedium, gasOpticalProperties } from '../../src/engine/atmosphere/volume.ts';
import { createAtmosphericState, cellThermodynamics, addCellHeat, equilibrateCondensates,
  advectAtmosphere, sedimentCondensates, atmosphericBudget, advanceAtmosphere } from '../../src/engine/atmosphere/dynamics.ts';
import { saturationBar } from '../../src/planet-formation.ts';
import { gases } from '../../src/atmosphere.ts';

const R=8.314462618;
const near=(actual,expected,tol=1e-10)=>assert.ok(Math.abs(actual-expected)<=tol*Math.max(1,Math.abs(expected)),`${actual} != ${expected}`);
const sum=a=>a.reduce((s,x)=>s+x,0);
function setup(temperatureK=250,composition=[{gas:'nitrogen',percent:95},{gas:'water',percent:5}],settlingMps=.02){
  const atmosphere={pressureBar:1,composition,optics:{aerosols:{opticalDepth550:0,scaleHeightRatio:1,
    angstromExponent:0,singleScatteringAlbedo:[1,1,1],asymmetry:[0,0,0]}}};
  const {volume,optical}=volumeFromAtmosphere(atmosphere,6371,9.81,temperatureK-273.15,1000,4,12);
  return {state:createAtmosphericState(volume,composition,{settlingMps}),optical};
}
function conserved(before,after){
  for(const gas of Object.keys(before.speciesKg)) near(after.speciesKg[gas],before.speciesKg[gas]);
  near(after.energyJ,before.energyJ);
}
test('initial gas species partition reference mass and reproduce baseline optical field',()=>{
  const {state,optical}=setup();
  const v=state.volume;
  for(let i=0;i<v.cellCount;i++){
    near(state.gases.reduce((m,g)=>m+g.massKg[i],0),v.gasMassKg[i]);
    near(cellThermodynamics(state,i).temperatureK,250);
    assert.ok(cellThermodynamics(state,i).pressurePa>0);
  }
  const r=v.profile.centerRadiusM[5],p=[r,0,0];
  const resolved=sampleMedium(v,optical,p);
  const components=v.gasComponents;
  v.gasComponents=undefined;
  const fixed=sampleMedium(v,optical,p);
  v.gasComponents=components;
  for(let c=0;c<3;c++) near(resolved.extinction[c],fixed.extinction[c],1e-12);
});
test('supersaturation creates suspended condensate and latent warming without losing mass or energy',()=>{
  const {state}=setup(),i=0,c=state.condensates[0];
  const before=atmosphericBudget(state),old=c.vapor.massKg[i];
  equilibrateCondensates(state,1);
  const t=cellThermodynamics(state,i).temperatureK;
  assert.ok(t>250&&c.particles.massKg[i]>0&&c.vapor.massKg[i]<old);
  near(c.vapor.massKg[i]+c.particles.massKg[i],old);
  const partial=c.vapor.massKg[i]/c.vapor.molarMassKg*R*t/cellVolume(state.volume,i);
  near(partial,saturationBar('water',t)*1e5,1e-8);
  conserved(before,atmosphericBudget(state));
});
test('externally heated cell evaporates existing particles and accounts for supplied energy',()=>{
  const {state}=setup(),i=0,c=state.condensates[0];
  equilibrateCondensates(state,1);
  const initial=c.particles.massKg[i],before=atmosphericBudget(state);
  const t=cellThermodynamics(state,i),heat=t.heatCapacityJPerK*(400-t.temperatureK);
  addCellHeat(state,i,heat);
  const heated=atmosphericBudget(state);
  near(heated.energyJ-before.energyJ,heat,1e-7);
  equilibrateCondensates(state,1);
  assert.ok(c.particles.massKg[i]<initial);
  conserved(heated,atmosphericBudget(state));
  assert.throws(()=>addCellHeat(state,i,-state.sensibleJ[i]),/heat input/);
});
test('vertical transport moves each species and energy on true radial face areas',()=>{
  const {state}=setup(),v=state.volume,n=v.mesh.count,nz=v.profile.input.levels;
  equilibrateCondensates(state,1);
  const before=atmosphericBudget(state),radialMps=new Float64Array((nz+1)*n);
  radialMps[n]=2;
  const vapor=state.condensates[0].vapor.massKg,cloud=state.condensates[0].particles.massKg;
  const oldV=vapor[n],oldC=cloud[n],oldH=state.sensibleJ[n];
  advectAtmosphere(state,{radialMps},100);
  assert.ok(vapor[n]>oldV&&cloud[n]>oldC&&state.sensibleJ[n]>oldH);
  conserved(before,atmosphericBudget(state));
  radialMps[0]=1;
  assert.throws(()=>advectAtmosphere(state,{radialMps},1),/boundary/i);
});
test('horizontal shared-edge flow and large CFL steps conserve extensive fields',()=>{
  const {state}=setup(),v=state.volume,ne=v.mesh.edges.length;
  const edgeMps=new Float64Array(v.profile.input.levels*ne);
  edgeMps[0]=100;
  const edge=v.mesh.edges[0],g=state.gases[0].massKg,old=g[edge.j],before=atmosphericBudget(state);
  advectAtmosphere(state,{edgeMps},100000);
  assert.ok(g[edge.j]>old);
  for(const f of state.gases) assert.ok(f.massKg.every(x=>x>=0&&Number.isFinite(x)));
  conserved(before,atmosphericBudget(state));
});
test('sedimentation moves condensate into lower levels and deposits mass and energy at bottom',()=>{
  const {state}=setup(250,undefined,1),v=state.volume,n=v.mesh.count;
  equilibrateCondensates(state,1);
  const c=state.condensates[0],before=atmosphericBudget(state);
  const top=c.particles.massKg[(v.profile.input.levels-1)*n];
  const airborne=sum(c.particles.massKg);
  sedimentCondensates(state,1000);
  assert.ok(sum(c.depositedKg)>0&&sum(c.depositedSensibleJ)>0);
  assert.ok(sum(c.particles.massKg)<airborne);
  assert.ok(c.particles.massKg[(v.profile.input.levels-1)*n]<=top);
  conserved(before,atmosphericBudget(state));
});
test('condensing methane reduces gas absorption while adding particle scattering',()=>{
  const composition=[{gas:'nitrogen',percent:80},{gas:'methane',percent:20}];
  const {state,optical}=setup(85,composition),v=state.volume;
  const r=v.profile.centerRadiusM[0],p=[r,0,0];
  const clear=sampleMedium(v,optical,p);
  equilibrateCondensates(state,1);
  const cloudy=sampleMedium(v,optical,p);
  assert.ok(sum(state.condensates[0].particles.massKg)>0);
  assert.ok(cloudy.scattering[0]>clear.scattering[0]);
  // Compute absorption with particles temporarily omitted to avoid subtractive
  // cancellation of the much larger scattering terms in an optically thick cell.
  const saved=v.particles;v.particles=[];
  const gas=sampleMedium(v,optical,p);v.particles=saved;
  assert.ok(gas.extinction[0]-gas.scattering[0]<clear.extinction[0]-clear.scattering[0]);
});
test('closed atmosphere step is deterministic and conservative',()=>{
  const a=setup().state,b=setup().state,before=atmosphericBudget(a);
  for(let k=0;k<3;k++){advanceAtmosphere(a,60);advanceAtmosphere(b,60);}
  assert.equal(a.timeSeconds,180);
  assert.deepEqual(a.sensibleJ,b.sensibleJ);
  assert.deepEqual(a.condensates[0].particles.massKg,b.condensates[0].particles.massKg);
  conserved(before,atmosphericBudget(a));
});
test('dry gas atmosphere transports without creating synthetic cloud particles',()=>{
  const {state}=setup(288,[{gas:'nitrogen',percent:100}]);
  const before=atmosphericBudget(state);
  advanceAtmosphere(state,300);
  assert.equal(state.condensates.length,0);
  assert.equal(state.volume.particles.length,0);
  conserved(before,atmosphericBudget(state));
});
