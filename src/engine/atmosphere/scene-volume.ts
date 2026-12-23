import type { PlanetAtmosphere } from '../../atmosphere';
import { volumeFromAtmosphere } from './volume';
import { createAtmosphericState,equilibrateCondensates } from './dynamics';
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
}
// A frozen optical snapshot for opt-in scene integration. Time evolution
// and worker publication are deliberately separate from rendering.
export function createSceneVolume(input:SceneVolumeInput){
  const ratio=input.topPressureRatio??.001,t=input.temperatureC+273.15;
  const contrast=input.temperatureContrastK??8;
  if(!Number.isFinite(ratio)||ratio<=0||ratio>=1||!Number.isFinite(contrast)||contrast<0||contrast>30)
    throw new RangeError('Invalid scene volume parameters');
  const {volume,optical}=volumeFromAtmosphere(input.atmosphere,input.radiusKm,input.gravity,input.temperatureC,
    input.atmosphere.pressureBar*1e5*ratio,8,16,{lapseExponent:.18,minimumTemperatureK:Math.max(1,t*.55)});
  const state=createAtmosphericState(volume,input.atmosphere.composition);
  const circulation=createCirculation(state,{rotationHours:input.rotationHours});
  relaxRadiativeTemperature(circulation,1800,1800,(d,_r,ref)=>Math.max(1,ref+contrast*d[2]));
  equilibrateCondensates(state,1);
  return buildOpticalVolumeAtlas(volume,optical,48,25);
}
