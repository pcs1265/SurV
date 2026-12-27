import { sphereAtlasMap,type CloudSphere } from '../../cloud-sphere';
import { parcelRotation,type Vortex } from '../../atmospheric-vortices';
import type { AtmosphericState } from './dynamics';
import { addParticlePopulation } from './volume';

export const traceSpectrum=[.025,.35,1] as const;

const replacementRate=20;
export function replacementField(mesh:CloudSphere,w:number,h:number,ascent:Float64Array){
  const {indices,weights}=sphereAtlasMap(mesh,w,h);
  return Float32Array.from({length:w*h},(_,i)=>{
    let activity=0;
    for(let k=i*4;k<i*4+4;k++)activity+=weights[k]*ascent[indices[k]];
    return replacementRate*activity;
  });
}

// Reduced mixing closure. Trapped parcels exchange more slowly with
// freshly lifted material. The no-dilution yield bounds the enhancement.
export function retainedPigment(replacement:number,rotation:number){
  const exchange=1/(1+rotation*rotation);
  return (1+replacement)/(1+replacement*exchange);
}

export function retentionField(w:number,h:number,storms:Vortex[]){
  return Float32Array.from({length:w*h},(_,i)=>{
    const j=Math.floor(i/w),v=j/(h-1),y=Math.sin(Math.PI*(v-.5));
    const r=j===0||j===h-1?0:Math.sin(Math.PI*v),lon=2*Math.PI*(i%w)/w;
    return parcelRotation(r*Math.cos(lon),y,r*Math.sin(lon),storms);
  });
}

// Illustrative trace pigment on irradiated ammonia particles in methane-bearing
// air. The tagged mass is part of the host inventory, never extra bulk mass.
// The spectrum and yield are reduced-model parameters, not measured chemistry.
export function initializeTraceAbsorber(state:AtmosphericState,ascent:Float64Array){
  const methane=state.gases.find(g=>g.species==='methane');
  const host=state.condensates.find(c=>c.species==='ammonia')?.particles;
  if(!methane||!host||!host.massKg.some(m=>m>0))return;
  const {volume:v}=state;
  const tag=addParticlePopulation(v,{
    radiusM:1e-7,materialDensity:1000,
    traceAbsorber:true,extinctionEfficiency:traceSpectrum,singleScatteringAlbedo:[0,0,0],
  });
  const n=v.mesh.count;
  const crossSection=3/(2*host.radiusM*host.materialDensity);
  for(let j=0;j<n;j++){
    // Fresh condensate dilutes the irradiated fraction. Steady production
    // balances background loss plus replacement by rising parcels.
    const yieldFraction=.04/(1+replacementRate*ascent[j]);
    let overhead=0;
    for(let k=v.profile.input.levels-1;k>=0;k--){
      const i=k*n+j;
      const area=v.mesh.area[j]*v.profile.centerRadiusM[k]**2;
      const depth=crossSection*host.massKg[i]/area;
      const exposed=Math.exp(-overhead)*(depth>0?-Math.expm1(-depth)/depth:1);
      const precursor=methane.massKg[i]/(methane.massKg[i]+.01*v.gasMassKg[i]);
      tag.massKg[i]=host.massKg[i]*yieldFraction*precursor*exposed;
      overhead+=depth;
    }
  }
  state.traceMassKg.push(tag.massKg);
  return tag;
}
