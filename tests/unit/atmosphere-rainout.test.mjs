import test from 'node:test';
import assert from 'node:assert/strict';
import { planets,surfaceGravity,planetAppearance } from '../../src/planets.ts';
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

test('Selene scene atlas preserves clear paths as well as optically thick clouds',async()=>{
  const {createSceneVolume}=await import('../../src/engine/atmosphere/scene-volume.ts');
  const a=createSceneVolume({atmosphere:selene.atmosphere,radiusKm:selene.radiusKm,gravity:surfaceGravity(selene),
    temperatureC:selene.temperatureC,rotationHours:selene.spin.periodHours,seed:selene.seed,appearance:planetAppearance(selene)});
  assert.ok(a.cloudDetail,'catalog turbulence reconstruction missing');
  const {sampleNormalizedOpticalAtlas}=await import('../../src/engine/atmosphere/optical-atlas.ts');
  let clear=0,cloudy=0,area=0,min=Infinity,max=0,baseCrossSection=0,detailCrossSection=0;
  // Integrate the actual reconstructed optical field on a finer angular
  // grid. Separate the undistributed coarse field for the conservation check.
  const coarse={...a,cloudDetail:undefined},width=a.cloudDetail.width,height=a.cloudDetail.height;
  for(let y=1;y<height-1;y+=2)for(let x=0;x<width;x+=2){
    const lat=(y/(height-1)-.5)*Math.PI,lon=x/width*Math.PI*2,weight=Math.cos(lat);
    const d=[Math.cos(lat)*Math.cos(lon),Math.sin(lat),Math.cos(lat)*Math.sin(lon)];
    let tau=0,base=0,fine=0;
    const at=(grid,k)=>{const r=1+grid.radii[k];return sampleNormalizedOpticalAtlas(grid,d.map(v=>v*r));};
    let prev=at(a,0),prevBase=at(coarse,0);
    for(let k=1;k<a.depth;k++){
      const m=at(a,k),mBase=at(coarse,k),dr=a.radii[k]-a.radii[k-1],r0=(1+a.radii[k-1])**2,r1=(1+a.radii[k])**2;
      tau+=(m.extinction[1]+prev.extinction[1])*.5*dr;
      const particle=m=>m.scattering[1]-m.rayleighScattering[1];
      base+=(particle(prevBase)*r0+particle(mBase)*r1)*.5*dr;
      fine+=(particle(prev)*r0+particle(m)*r1)*.5*dr;
      prev=m;prevBase=mBase;
    }
    const tr=Math.exp(-tau);
    min=Math.min(min,tau);max=Math.max(max,tau);area+=weight;
    baseCrossSection+=weight*base;detailCrossSection+=weight*fine;
    if(tr>.5)clear+=weight;
    if(tr<.1)cloudy+=weight;
  }
  assert.ok(Math.abs(detailCrossSection/baseCrossSection-1)<.10,'fine quadrature cross section drift');
  console.log('Selene atlas green optical depth range '+min+'..'+max+'; clear area '+clear/area+'; cloudy area '+cloudy/area);
  assert.ok(clear/area>.20,'no adequate clear transmission paths');
  assert.ok(cloudy/area>.03,'clouds disappeared entirely');
});
