import { airFields } from './parcel-air';
import { createSceneVolume,type SceneVolumeInput } from './scene-volume';
import type { OpticalVolumeAtlas } from './optical-atlas';
export type SceneVolumeResult={atlas:OpticalVolumeAtlas}|{error:string};
self.addEventListener('message',({data}:MessageEvent<SceneVolumeInput>)=>{
  try{
    const atlas=createSceneVolume(data);
    const result:SceneVolumeResult={atlas};
    self.postMessage(result,{transfer:[...(atlas.boundary?[atlas.boundary.data.buffer]:[]),atlas.radii.buffer,atlas.extinction.buffer,atlas.scattering.buffer,
      atlas.rayleighScattering.buffer,atlas.particleMoment.buffer,
      ...(atlas.motion?[atlas.motion.base.data.buffer,atlas.motion.columns.buffer]:[]),
      ...(atlas.gasExtinction?[atlas.gasExtinction.buffer]:[]),
      ...(atlas.motion?.strata?[atlas.motion.strata.scatter.buffer]:[]),
      ...(atlas.motion?.strata?.air?airFields(atlas.motion.strata.air).map(f=>f.buffer):[]),
      ...(atlas.motion?.strata?.trace?[atlas.motion.strata.trace.buffer]:[]),
      ...(atlas.cloudDetail?[atlas.cloudDetail.data.buffer]:[]),
      ...(atlas.verticalColumns?[atlas.verticalColumns.buffer]:[])]});
  }catch(error){
    const result:SceneVolumeResult={error:error instanceof Error?error.message:String(error)};
    self.postMessage(result);
  }
});
