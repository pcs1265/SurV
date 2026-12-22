// Version 1 binary mesh: little-endian float32 XYZ, followed by uint32
// triangle indices. Counts and an origin-centred conservative bound are
// supplied in the scene catalogue, before downloading any payload.
export interface MeshAsset {
  readonly kind:'asset';
  readonly url:string;
  readonly vertexCount:number;
  readonly indexCount:number;
  readonly radiusMeters:number;
}
export interface LoadedTriangles {
  readonly kind:'triangles';
  readonly positions:Float32Array;
  readonly indices:Uint32Array;
  readonly normals?:Float32Array;
}
export const maxMeshAssetBytes=8*1024*1024;
export function meshAssetBytes(asset:MeshAsset){return asset.vertexCount*12+asset.indexCount*4;}
export function validateMeshAsset(asset:MeshAsset){
  if(typeof asset.url!=='string'||!asset.url.trim()||
    !Number.isSafeInteger(asset.vertexCount)||asset.vertexCount<3||
    !Number.isSafeInteger(asset.indexCount)||asset.indexCount<3||asset.indexCount%3||
    meshAssetBytes(asset)>maxMeshAssetBytes||!Number.isFinite(asset.radiusMeters)||asset.radiusMeters<=0)
    throw new RangeError('Invalid mesh asset descriptor');
}
export function decodeMeshAsset(asset:MeshAsset,buffer:ArrayBuffer):LoadedTriangles{
  validateMeshAsset(asset);
  if(buffer.byteLength!==meshAssetBytes(asset))throw new RangeError('Mesh asset length mismatch');
  const data=new DataView(buffer),positions=new Float32Array(asset.vertexCount*3),indices=new Uint32Array(asset.indexCount);
  for(let i=0;i<positions.length;i+=3){
    const x=data.getFloat32(i*4,true),y=data.getFloat32((i+1)*4,true),z=data.getFloat32((i+2)*4,true);
    if(!Number.isFinite(x)||!Number.isFinite(y)||!Number.isFinite(z)||Math.hypot(x,y,z)>asset.radiusMeters)
      throw new RangeError('Mesh vertex exceeds declared bounds');
    positions[i]=x;positions[i+1]=y;positions[i+2]=z;
  }
  for(let i=0;i<indices.length;i++){
    const index=data.getUint32(positions.byteLength+i*4,true);
    if(index>=asset.vertexCount)throw new RangeError('Mesh index out of range');
    indices[i]=index;
  }
  return {kind:'triangles',positions,indices};
}
export async function fetchMeshAsset(asset:MeshAsset,signal:AbortSignal):Promise<LoadedTriangles>{
  validateMeshAsset(asset);
  const url=new URL(asset.url,globalThis.location?.href);
  if(url.protocol!=='http:'&&url.protocol!=='https:')throw new Error('Mesh asset requires HTTP(S)');
  const response=await fetch(url,{signal});
  if(!response.ok||!response.body)throw new Error('Mesh asset HTTP '+response.status);
  // Bound decoded HTTP response size even without Content-Length.
  const bytes=new Uint8Array(meshAssetBytes(asset)),reader=response.body.getReader();
  let offset=0;
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      if(offset+value.length>bytes.length)throw new RangeError('Mesh asset exceeds declared length');
      bytes.set(value,offset);offset+=value.length;
    }
    if(offset!==bytes.length)throw new RangeError('Mesh asset truncated');
    return decodeMeshAsset(asset,bytes.buffer);
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
type Loader=(asset:MeshAsset,signal:AbortSignal)=>Promise<LoadedTriangles>;
type Request={asset:MeshAsset;controller:AbortController;data?:LoadedTriangles};

// At most two outstanding or decoded-but-not-consumed payloads. A
// cancelled fetch holds its physical concurrency slot until it settles.
export class MeshAssetRequests{
  private entries=new Map<string,Request>();
  private failed=new Map<string,MeshAsset>();
  private inFlight=0;
  private readonly load:Loader;
  private readonly changed:()=>void;
  constructor(load:Loader=fetchMeshAsset,changed:()=>void=()=>{}){
    this.load=load;this.changed=changed;
  }
  has(id:string){return this.entries.get(id)?.data!==undefined;}
  take(id:string){
    const entry=this.entries.get(id);
    if(!entry?.data)return;
    this.entries.delete(id);
    this.changed(); // Consumption frees a slot for another eligible asset.
    return entry.data;
  }
  reconcile(wanted:ReadonlyMap<string,MeshAsset>){
    for(const [id,asset] of this.failed)if(wanted.get(id)!==asset)this.failed.delete(id);
    const selected=new Map<string,MeshAsset>();
    for(const [id,asset] of wanted){if(this.failed.has(id))continue;selected.set(id,asset);if(selected.size===2)break;}
    for(const [id,entry] of this.entries){
      if(selected.get(id)!==entry.asset){this.entries.delete(id);entry.controller.abort();}
    }
    let occupied=this.inFlight;
    for(const entry of this.entries.values())if(entry.data)occupied++;
    for(const [id,asset] of selected){
      if(occupied>=2)break;
      if(this.entries.has(id))continue;
      const entry:Request={asset,controller:new AbortController()};
      this.entries.set(id,entry);occupied++;this.inFlight++;
      void Promise.resolve().then(()=>this.load(asset,entry.controller.signal)).then(data=>{
        if(this.entries.get(id)===entry)entry.data=data;
      },error=>{
        if(this.entries.get(id)===entry){
          this.entries.delete(id);this.failed.set(id,asset);
          console.warn('Local mesh asset failed:',id,error);
        }
      }).finally(()=>{
        this.inFlight--;
        // A stale completion cannot publish data but may release a slot
        // for a newer demand, so wake the latest scene too.
        this.changed();
      });
    }
  }
  clear(){for(const entry of this.entries.values())entry.controller.abort();this.entries.clear();this.failed.clear();}
}
