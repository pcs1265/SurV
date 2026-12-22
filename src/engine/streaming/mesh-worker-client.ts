import {fetchMeshAsset,type MeshAsset,type LoadedTriangles} from './mesh-assets';
import type {MeshWorkerRequest,MeshWorkerResult} from './mesh-asset-worker';
type Pending={resolve:(data:LoadedTriangles)=>void;reject:(error:unknown)=>void;detach:()=>void};

export function createMeshWorkerClient(createWorker=()=>new Worker(new URL('./mesh-asset-worker.ts',import.meta.url),{type:'module'})){
  let worker:Worker|undefined,unavailable=false,serial=0;
  const pending=new Map<number,Pending>();
  function reset(error:unknown=new DOMException('Mesh worker reset','AbortError')){
    const old=worker;worker=undefined;old?.terminate();
    for(const entry of pending.values()){entry.detach();entry.reject(error);}
    pending.clear();
  }
  function ensure(){
    if(worker||unavailable)return worker;
    try{
      const next=createWorker();
      worker=next;
      next.addEventListener('message',({data}:MessageEvent<MeshWorkerResult>)=>{
        if(worker!==next)return;
        const entry=pending.get(data.id);if(!entry)return;
        pending.delete(data.id);entry.detach();
        if('error' in data)entry.reject(new Error(data.error));
        else entry.resolve(data.data);
      });
      const fail=()=>{
        if(worker!==next)return;
        unavailable=true;reset(new Error('Mesh asset worker failed'));
      };
      next.addEventListener('error',fail);
      next.addEventListener('messageerror',fail);
    }catch{unavailable=true;reset();}
    return worker;
  }
  return {
    async load(asset:MeshAsset,signal:AbortSignal):Promise<LoadedTriangles>{
      signal.throwIfAborted();
      // Resolve on the document, not relative to the worker bundle URL.
      const url=new URL(asset.url,globalThis.location?.href).href;
      const next=ensure();
      if(!next)return fetchMeshAsset({...asset,url},signal);
      const id=++serial;
      return new Promise((resolve,reject)=>{
        const cancel=()=>{
          // Retain the request until the worker acknowledges completion.
          // The outer request queue must not release physical capacity early.
          const message:MeshWorkerRequest={id,cancel:true};
          try{next.postMessage(message);}catch(error){reset(error);}
        };
        const detach=()=>signal.removeEventListener('abort',cancel);
        pending.set(id,{resolve:data=>signal.aborted?reject(signal.reason):resolve(data),reject,detach});
        signal.addEventListener('abort',cancel,{once:true});
        const message:MeshWorkerRequest={id,asset:{...asset,url}};
        try{next.postMessage(message);}catch(error){pending.delete(id);detach();reject(error);}
      });
    },
    reset,
  };
}
