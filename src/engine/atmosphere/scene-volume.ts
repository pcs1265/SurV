import { gasThermodynamics,type PlanetAtmosphere } from '../../atmosphere';
import { volumeFromAtmosphere } from './volume';
import { createAtmosphericState } from './dynamics';
import { initialAscentActivity } from './initial-ascent';
import { initializeRainoutColumns } from './rainout-initialization';
import { createCirculation,relaxRadiativeTemperature } from './circulation';
import { buildOpticalVolumeAtlas } from './optical-atlas';

export interface SceneVolumeInput {
  atmosphere:PlanetAtmosphere;
  radiusKm:number;
  gravity:number;
  temperatureC:number;
  rotationHours:number;
  topPressureRatio?:number;
  // Explicit experimental initial temperature perturbation. No cloud mask.
  temperatureContrastK?:number;
  seed?:number;
}
// A frozen optical snapshot for catalog scene integration. Time evolution
// and worker publication are deliberately separate from rendering.
export function createSceneVolume(input:SceneVolumeInput){
  const ratio=input.topPressureRatio??.001,t=input.temperatureC+273.15;
  const contrast=input.temperatureContrastK??8;
  if(!Number.isFinite(ratio)||ratio<=0||ratio>=1||!Number.isFinite(contrast)||contrast<0||contrast>30)
    throw new RangeError('Invalid scene volume parameters');
  const pressure=input.atmosphere.pressureBar*1e5;
  const total=input.atmosphere.composition.reduce((s,g)=>s+g.percent,0);
  const thermo=gasThermodynamics(input.atmosphere.composition.map(g=>({...g,percent:100*g.percent/total})));
  const binding=input.gravity*input.radiusKm*1000/(thermo.gasConstant*t);
  if(!Number.isFinite(binding)||binding<3||!(pressure>0)||!(t>=1))
    throw new RangeError('Atmospheric continuum not reachable in a bound hydrostatic model');
  // Cap the finite hydrostatic domain at 2 reference radii. Solve for the
  // pressure at that potential, rather than asking the solver for a
  // physically unreachable top. This is a computational boundary, not
  // a prediction of an exobase or an escaping wind.
  const k=.18,floor=Math.max(1,t*.55),xc=Math.log(t/floor)/k;
  const required=(x:number)=>-Math.expm1(-k*Math.min(x,xc))/k+(floor/t)*Math.max(0,x-xc);
  const desired=-Math.log(ratio);
  let lo=0,hi=desired;
  if(required(hi)>binding*.5){
    for(let i=0;i<64;i++){const mid=(lo+hi)/2;if(required(mid)>binding*.5)hi=mid;else lo=mid;}
  }else lo=hi;
  const topPressure=pressure*Math.exp(-lo);
  const {volume,optical}=volumeFromAtmosphere(input.atmosphere,input.radiusKm,input.gravity,input.temperatureC,
    topPressure,8,16,{lapseExponent:k,minimumTemperatureK:floor});
  const state=createAtmosphericState(volume,input.atmosphere.composition);
  const circulation=createCirculation(state,{rotationHours:input.rotationHours});
  relaxRadiativeTemperature(circulation,1800,1800,(d,_r,ref)=>Math.max(1,ref+contrast*d[2]));
  const activity=initialAscentActivity(volume.mesh,volume.profile.input.radiusM,input.rotationHours,
    thermo.gasConstant,contrast,input.seed??Math.round(input.radiusKm*1000));
  initializeRainoutColumns(state,activity);
  return buildOpticalVolumeAtlas(volume,optical,32,17);
}
