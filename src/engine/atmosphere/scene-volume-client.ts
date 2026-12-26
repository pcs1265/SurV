import type { SceneVolumeInput } from './scene-volume';
import type { OpticalVolumeAtlas } from './optical-atlas';
import type { SceneVolumeResult } from './scene-volume-worker';

// Single bounded build per worker. No synchronous main-thread fallback.
// A superseded scene aborts and terminates its worker; transferred buffers
// belong exclusively to the current scene.
export function prepareSceneVolume(input:SceneVolumeInput,signal:AbortSignal,
  makeWorker=()=>new Worker(new URL('./scene-volume-worker.ts',import.meta.url),{type:'module'})):Promise<OpticalVolumeAtlas>{
  return new Promise((resolve,reject)=>{
    if(signal.aborted){reject(signal.reason);return;}
    let worker:Worker;
    try{worker=makeWorker();}catch(error){reject(error);return;}
    let finished=false;
    const settle=(fn:()=>void)=>{
      if(finished)return;finished=true;
      signal.removeEventListener('abort',abort);
      worker.terminate();fn();
    };
    const abort=()=>settle(()=>reject(signal.reason));
    signal.addEventListener('abort',abort,{once:true});
    worker.addEventListener('message',({data}:MessageEvent<SceneVolumeResult>)=>{
      if('error' in data)settle(()=>reject(new Error(data.error)));
      else settle(()=>resolve(data.atlas));
    });
    const fail=()=>settle(()=>reject(new Error('Physical volume worker failed')));
    worker.addEventListener('error',fail);
    worker.addEventListener('messageerror',fail);
    try{worker.postMessage(input);}catch(error){settle(()=>reject(error));}
  });
}
