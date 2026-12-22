import type {MeshGeometry} from '../core/local-mesh';

// Conservative attribute/index payload estimates for the current WebGL
// geometry constructors. Not a driver VRAM measurement. Index data for
// arbitrary meshes is charged at 32 bits even when stored as Uint16.
export function meshGeometryBytes(g:MeshGeometry){
  if(g.kind==='box')return 24*8*4+36*2;
  if(g.kind==='sphere')return 33*21*8*4+32*19*6*2;
  if(g.kind==='asset')return g.vertexCount*24+g.indexCount*4;
  return g.positions.length*8+g.indices.length*4;
}

export class StagingBudget{
  private readonly entries=new Map<string,number>();
  private used=0;
  readonly maxBytes:number;
  readonly maxCount:number;
  constructor(maxBytes:number,maxCount:number){
    if(!Number.isSafeInteger(maxBytes)||maxBytes<0||!Number.isSafeInteger(maxCount)||maxCount<0)
      throw new RangeError('Invalid staging budget');
    this.maxBytes=maxBytes;this.maxCount=maxCount;
  }
  get bytes(){return this.used;}
  get count(){return this.entries.size;}
  allows(bytes:number){return Number.isSafeInteger(bytes)&&bytes>=0&&this.count<this.maxCount&&bytes<=this.maxBytes-this.used;}
  reserve(id:string,bytes:number){
    if(this.entries.has(id)||!this.allows(bytes))return false;
    this.entries.set(id,bytes);this.used+=bytes;return true;
  }
  release(id:string){
    const bytes=this.entries.get(id);
    if(bytes!==undefined){this.used-=bytes;this.entries.delete(id);}
  }
  clear(){this.entries.clear();this.used=0;}
}
