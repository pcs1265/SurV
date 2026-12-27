import type { PhysicalSurface } from '../../planet-formation';
import type { CloudMotion,CloudFrame } from './cloud-motion';

// One outstanding sample per visible volume. Coalesce fast-forward requests
// and publish completed frames so continuous playback cannot starve the view.
export function createCloudPlayback(source:CloudMotion,model:PhysicalSurface,seed:number,
  publish:(data:CloudFrame)=>void,
  makeWorker=()=>new Worker(new URL('./cloud-motion-worker.ts',import.meta.url),{type:'module'})){
  let worker:Worker|undefined;
  let wanted=0,displayed=0,pending:number|undefined,closed=false;
  function dispose(){
    closed=true;
    worker?.terminate();
    worker=undefined;
  }
  function fail(){
    dispose();
    console.warn('Cloud motion unavailable, retaining last density field');
  }
  function request(){
    if(closed||pending!==undefined||wanted===displayed)return;
    try{
      const init=worker?undefined:{source,model,seed};
      if(!worker){
        worker=makeWorker();
        worker.addEventListener('error',fail);
        worker.addEventListener('messageerror',fail);
        worker.addEventListener('message',({data}:MessageEvent<CloudFrame>)=>{
          if(closed||pending===undefined)return;
          const frame=pending;
          pending=undefined;
          if(wanted!==displayed){
            displayed=frame;
            publish(data);
          }
          request();
        });
      }
      pending=wanted;
      worker.postMessage({seconds:pending,init});
    }catch{fail();}
  }
  return {
    advance(hours:number){
      // Sample at one simulated minute. Camera motion alone does no work.
      const time=Math.floor(hours*60)*60;
      if(!Number.isFinite(time))throw new RangeError('Invalid cloud time');
      wanted=time;
      request();
    },
    dispose,
  };
}
