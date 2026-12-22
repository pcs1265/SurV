import type {MeshGeometry} from '../core/local-mesh';
type Key=string|object;
type Entry<T>={value:T;refs:number;uploaded:boolean};
// Only immutable geometry descriptors participate. Inline indexed meshes
// share by descriptor identity; primitives and versioned asset URLs by
// exact shape/metadata. No per-frame hashing of large vertex arrays.
export function geometryKey(g:MeshGeometry):Key{
  switch(g.kind){
    case 'box':return 'box:'+g.sizeMeters.join(',');
    case 'sphere':return 'sphere:'+g.radiusMeters;
    case 'asset':return JSON.stringify(['asset',g.url,g.vertexCount,g.indexCount,g.radiusMeters]);
    case 'triangles':return g;
  }
}
export class SharedGeometry<T extends {dispose():void}>{
  private readonly entries=new Map<Key,Entry<T>>();
  has(key:Key){return this.entries.has(key);}
  get count(){return this.entries.size;}
  acquire(key:Key,create:()=>T):T{
    const old=this.entries.get(key);
    if(old){old.refs++;return old.value;}
    const value=create();this.entries.set(key,{value,refs:1,uploaded:false});return value;
  }
  upload(key:Key,upload:(value:T)=>void){
    const entry=this.entries.get(key);
    if(!entry)throw Error('Geometry is not resident');
    if(entry.uploaded)return;
    upload(entry.value);entry.uploaded=true;
  }
  release(key:Key){
    const entry=this.entries.get(key);
    if(!entry)throw Error('Unbalanced geometry release');
    if(--entry.refs===0){this.entries.delete(key);entry.value.dispose();}
  }
}
