import {BufferAttribute,BufferGeometry} from 'three';
import {fetchMeshAsset,type MeshAsset,type LoadedTriangles} from './mesh-assets';

export type MeshWorkerRequest={id:number;asset:MeshAsset}|{id:number;cancel:true};
export type MeshWorkerResult={id:number;data:LoadedTriangles}|{id:number;error:string};
const active=new Map<number,AbortController>();
self.addEventListener('message',async({data:message}:MessageEvent<MeshWorkerRequest>)=>{
  const {id}=message;
  if('cancel' in message){active.get(id)?.abort();return;}
  const controller=new AbortController();
  active.set(id,controller);
  try{
    const data=await fetchMeshAsset(message.asset,controller.signal);
    controller.signal.throwIfAborted();
    // Use the same area-weighted normals as the inline Three.js path.
    // No WebGL context is created on this worker.
    const geometry=new BufferGeometry();
    geometry.setAttribute('position',new BufferAttribute(data.positions,3));
    geometry.setIndex(new BufferAttribute(data.indices,1));
    geometry.computeVertexNormals();
    const normals=geometry.getAttribute('normal').array as Float32Array;
    geometry.dispose();
    const result:MeshWorkerResult={id,data:{...data,normals}};
    self.postMessage(result,{transfer:[data.positions.buffer,data.indices.buffer,normals.buffer]});
  }catch(error){
    const result:MeshWorkerResult={id,error:error instanceof Error?error.message:String(error)};
    self.postMessage(result);
  }finally{active.delete(id);}
});
