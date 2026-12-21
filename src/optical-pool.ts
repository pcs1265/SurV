import { createAtmosphereColumnData } from './atmosphere-column';
import { prepareOptionalWasm } from './surface-wasm';
import { opticalRanges,mergeOpticalRanges,type OpticalRange } from './optical-partitions';

// Bound concurrency across all requests. Each worker has an independent
// WASM instance and memory; no SharedArrayBuffer / COOP / COEP dependency.
const parallelism=()=>Math.min(4,Math.max(1,Math.floor((typeof navigator==='undefined'?1:navigator.hardwareConcurrency||1)/2)));
let queue=Promise.resolve();
let workers:Worker[]=[];
let idle:ReturnType<typeof setTimeout>|undefined;
let disabled=false;
function release(){
  for(const worker of workers)worker.terminate();
  workers=[];
}
function request(worker:Worker,key:string,range:OpticalRange):Promise<Uint16Array>{
  return new Promise((resolve,reject)=>{
    const finish=()=>{
      clearTimeout(timer);worker.removeEventListener('message',message);
      worker.removeEventListener('error',error);worker.removeEventListener('messageerror',error);
    };
    const fail=(reason:unknown)=>{finish();reject(reason);};
    const message=(event:MessageEvent<{part?:Uint16Array;error?:string}>)=>{
      if(event.data.part instanceof Uint16Array){finish();resolve(event.data.part);}
      else fail(new Error(event.data.error??'Invalid optical worker result'));
    };
    const error=()=>fail(new Error('Optical worker failed'));
    const timer=setTimeout(()=>fail(new Error('Optical worker timed out')),30000);
    worker.addEventListener('message',message);worker.addEventListener('error',error);
    worker.addEventListener('messageerror',error);
    try{worker.postMessage({key,...range});}catch(reason){fail(reason);}
  });
}
async function compute(key:string){
  if(idle!==undefined){clearTimeout(idle);idle=undefined;}
  const n=parallelism();
  if(!disabled&&n>1&&typeof Worker!=='undefined'){
    try{
      while(workers.length<n)workers.push(new Worker(new URL('./optical-worker.ts',import.meta.url),{type:'module'}));
      const ranges=opticalRanges(n);
      const parts=await Promise.all(ranges.map((range,i)=>request(workers[i],key,range)));
      return mergeOpticalRanges(ranges,parts);
    }catch(error){
      disabled=true;release();console.warn('Optical worker pool unavailable; using single worker',error);
    }finally{
      if(workers.length)idle=setTimeout(release,15000);
    }
  }
  await prepareOptionalWasm();
  return createAtmosphereColumnData(key);
}
export function createParallelOpticalColumn(key:string,signal?:AbortSignal):Promise<Uint16Array>{
  const result=queue.then(async()=>{
    // Skip superseded jobs before they acquire workers. A running native
    // calculation can finish, but must not publish a cancelled result.
    signal?.throwIfAborted();
    const data=await compute(key);
    signal?.throwIfAborted();
    return data;
  });
  queue=result.then(()=>{},()=>{});
  return result;
}
