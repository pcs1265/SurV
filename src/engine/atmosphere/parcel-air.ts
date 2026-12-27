import type { AirDynamics } from './overturning';
import { annualMeanInsolation,latitudeInsolation } from '../../planet-insolation';
import type { PhysicalSurface } from '../../planet-formation';
import type { AtmosphericState } from './dynamics';
import type { GasOpticalProperties } from './volume';

// Level-major SI densities. Use the same relative hydrostatic interpolation
// for energy and total heat capacity so their ratio preserves temperature.
export interface ParcelAir extends AirDynamics {
  gas:Float32Array[];
  optical:GasOpticalProperties[];
  sensible:Float32Array;
  capacity:Float32Array;
  referenceK:Float64Array;
  illumination:Float32Array;
  replacement?:Float32Array;
}

export function incidentFlux(model:PhysicalSurface,w:number,h:number){
  const axis=model.climate.substellar;
  const profile=model.latitudeInsolation??annualMeanInsolation(model.obliquityDegrees??0);
  return Float32Array.from({length:w*h},(_,index)=>{
    const j=Math.floor(index/w),v=j/(h-1),y=Math.sin(Math.PI*(v-.5));
    if(!axis)return latitudeInsolation(profile,y);
    const r=j===0||j===h-1?0:Math.sin(Math.PI*v),lon=2*Math.PI*(index%w)/w;
    return 4*Math.max(0,r*(Math.cos(lon)*axis[0]+Math.sin(lon)*axis[2])+y*axis[1]);
  });
}

export function createAirSampler(state:AtmosphericState,model:PhysicalSurface,w:number,h:number){
  const {volume:v}=state,size=w*h*(2*v.profile.input.levels+1);
  const capacity=Float64Array.from(v.gasMassKg,(mass,i)=>{
    for(const c of state.condensates)mass+=c.particles.massKg[i];
    return mass*state.heatCapacityJkgK;
  });
  const air:ParcelAir={
    cv:state.heatCapacityJkgK,gravity:v.profile.input.gravity,omega:model.climate.omega,
    gasConstants:state.gases.map(g=>8.314462618/g.molarMassKg),
    illumination:incidentFlux(model,w,h),
    gas:state.gases.map(()=>new Float32Array(size)),
    optical:v.gasComponents!.map(g=>g.optical),
    sensible:new Float32Array(size),capacity:new Float32Array(size),
    referenceK:v.profile.cellTemperatureK,radiusM:v.profile.input.radiusM,
  };
  return {air,sensibleJ:state.sensibleJ,capacity};
}
export type AirSampler=ReturnType<typeof createAirSampler>;

export function airFields(air:ParcelAir){
  return [...air.gas,air.sensible,air.capacity];
}

// Closed-form first-order production and loss for a parcel with fixed
// exposure over the replay interval. The initial tag is the shielded
// equilibrium at mean insolation and reference temperature.
// One day and the activation temperature are illustrative parameters.
export function pigmentFraction(seconds:number,illumination:number,temperature:number,reference:number){
  const loss=Math.exp(Math.max(-3,Math.min(3,1200*(1/reference-1/temperature))));
  const rate=(illumination+loss)/86400;
  const equilibrium=2*illumination/(illumination+loss);
  return 1+(equilibrium-1)*-Math.expm1(-Math.max(0,seconds)*rate);
}

export function parcelOptics(air:ParcelAir,fields:Float32Array[],w:number,h:number,seconds:number,trace?:Float32Array){
  const {optical,radiusM,referenceK}=air;
  const sensible=fields[optical.length],capacity=fields[optical.length+1];
  const scattering=new Float32Array(sensible.length*3),extinction=new Float32Array(scattering.length);
  for(let g=0;g<optical.length;g++){
    const {scattering:s,absorption:a}=optical[g];
    for(let i=0;i<sensible.length;i++){
      const column=fields[g][i]*radiusM;
      for(let c=0;c<3;c++){
        scattering[3*i+c]+=column*s[c];
        extinction[3*i+c]+=column*(s[c]+a[c]);
      }
    }
  }
  if(trace){
    for(let k=0;k<=2*referenceK.length;k++){
      const ref=.5*(referenceK[Math.max(0,Math.floor((k-1)/2))]+referenceK[Math.min(referenceK.length-1,Math.floor(k/2))]);
      for(let j=0;j<h;j++){
        for(let i=(k*h+j)*w;i<(k*h+j+1)*w;i++){
          if(trace[i]>0&&capacity[i]>0)trace[i]*=pigmentFraction(seconds,air.illumination[i%(w*h)],sensible[i]/capacity[i],ref);
        }
      }
    }
  }
  return {scattering,extinction};
}
