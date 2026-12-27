import { createAirSampler } from './parcel-air';
import { applyCloudStrata,separateCloudStrata } from './cloud-strata';
import { initializeTraceAbsorber,replacementField } from './trace-absorber';
import { createCloudMotion } from './cloud-motion';
import { buildVerticalOpticalColumns,meanCloudHeight } from './vertical-columns';
import { buildCloudDensityDetail,particleColumns } from './cloud-density-detail';
import { createCloudColumn } from '../../cloud-field';
import type { PlanetAppearance } from '../../space-scene';
import { gasThermodynamics,type PlanetAtmosphere } from '../../atmosphere';
import { volumeFromAtmosphere } from './volume';
import { createAtmosphericState } from './dynamics';
import { initialAscentActivity } from './initial-ascent';
import { initializeRainoutColumns } from './rainout-initialization';
import { advanceCirculation,createCirculation,relaxRadiativeTemperature } from './circulation';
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
  appearance?:PlanetAppearance;
}
export function createSceneAtmosphere(input:SceneVolumeInput){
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
  const resolution=input.appearance?24:16;
  const {volume,optical}=volumeFromAtmosphere(input.atmosphere,input.radiusKm,input.gravity,input.temperatureC,
    topPressure,resolution,16,{lapseExponent:k,minimumTemperatureK:floor});
  const state=createAtmosphericState(volume,input.atmosphere.composition);
  const circulation=createCirculation(state,{rotationHours:input.rotationHours});
  relaxRadiativeTemperature(circulation,1800,1800,(d,_r,ref)=>Math.max(1,ref+contrast*d[2]));
  const activity=initialAscentActivity(volume.mesh,volume.profile.input.radiusM,input.rotationHours,
    thermo.gasConstant,contrast,input.seed??Math.round(input.radiusKm*1000));
  let detail:{anomaly:Float32Array;sourceDirections:Float32Array}|undefined;
  // The shortest density eddies span ~1/94 radian. Resolve them before
  // converting the anomaly to optical thickness in the worker.
  const detailWidth=1024,detailHeight=detailWidth/2+1;
  let ammoniaAscent=activity;
  if(input.appearance){
    const layers=input.appearance.atmosphere?.layers?.filter(layer=>layer.kind==='cloud')??[];
    const column=layers.length?createCloudColumn(layers,input.appearance.seed,input.appearance,resolution*6,resolution*3+1).initialVolumeForcing(detailWidth,detailHeight):undefined;
    detail=column?.detail;
    if(column&&column.mesh!==volume.mesh)throw new Error('Physical cloud forcing grid mismatch');
    const forcing=new Map(column?.species.map(driver=>[driver.species,driver] as const)??[]);
    ammoniaAscent=forcing.get('ammonia')?.activity??activity;
    initializeRainoutColumns(state,activity,forcing);
  }else initializeRainoutColumns(state,activity);
  initializeTraceAbsorber(state,ammoniaAscent);
  function snapshot(){
    const width=resolution*4,height=resolution*2+1;
    const trace=detail&&state.traceMassKg.length?new Float32Array(width*height*(2*volume.profile.input.levels+1)):undefined;
    const air=detail&&input.appearance?.physical?createAirSampler(state,input.appearance.physical,width,height):undefined;
    if(air&&trace)air.air.replacement=replacementField(volume.mesh,width,height,ammoniaAscent);
    const atlas=buildOpticalVolumeAtlas(volume,optical,width,height,trace,air);
    if(detail){
      const base=buildCloudDensityDetail(atlas,detailWidth,detailHeight,detail.anomaly,detail.sourceDirections);
      const appearance=input.appearance;
      if(appearance?.physical){
        const scaleHeight=thermo.gasConstant*t/(input.gravity*volume.profile.input.radiusM);
        const strata=separateCloudStrata(atlas,scaleHeight,trace,air?.air);
        const motion={base,columns:particleColumns(atlas),width,height,resolution,strata,movingBoundary:appearance.terrain==='gas',
          cloudHeight:meanCloudHeight(atlas)/scaleHeight};
        atlas.motion=motion;
        const {layers,boundary,...density}=createCloudMotion(motion,appearance.physical,appearance.seed)(state.timeSeconds);
        atlas.cloudDetail=density;
        atlas.boundary=boundary;
        if(layers)applyCloudStrata(atlas,layers);
      }else atlas.cloudDetail=base;
      atlas.verticalColumns??=buildVerticalOpticalColumns(atlas);
      atlas.meanCloudHeight=meanCloudHeight(atlas);
    }
    return atlas;
  }
  return {circulation,snapshot,advance:(seconds:number)=>advanceCirculation(circulation,seconds)};
}

export function createSceneVolume(input:SceneVolumeInput){
  return createSceneAtmosphere(input).snapshot();
}
