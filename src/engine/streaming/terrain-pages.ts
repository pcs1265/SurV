import type {Vec3} from '../../space-scene';
import {terrainCubeDirection,terrainTileKey,type TerrainTileId} from './terrain-tiles';

export const terrainPageLevel=4,terrainPageMinLevel=2,terrainPageSize=80,terrainPageGrid=2**terrainPageLevel,terrainPageSlots=8;
export const terrainPageGutter=1,terrainPageStorageSize=terrainPageSize+2*terrainPageGutter;
export const terrainPageFaceRows=28,terrainPageRows=6*terrainPageFaceRows;
// Exact inverse of the existing cube direction mapping.
export function terrainFaceUv(d:Vec3):{face:number;u:number;v:number}|undefined{
  const [x,y,z]=d,a=Math.abs(x),b=Math.abs(y),c=Math.abs(z);
  if(!Number.isFinite(a+b+c)||Math.max(a,b,c)===0)return;
  let face:number,u:number,v:number;
  if(a>=b&&a>=c){face=x>=0?0:1;u=(x>=0?-z:z)/a;v=-y/a;}
  else if(b>=c){face=y>=0?2:3;u=x/b;v=(y>=0?z:-z)/b;}
  else{face=z>=0?4:5;u=(z>=0?x:-x)/c;v=-y/c;}
  return {face,u:(u+1)*.5,v:(v+1)*.5};
}
// Estimate desired level from the centre ray's cube UV footprint.
export function terrainPageTargetLevel(uvPerPixel:number){
  if(!Number.isFinite(uvPerPixel)||uvPerPixel<0)return terrainPageMinLevel;
  for(let level=terrainPageLevel;level>terrainPageMinLevel;level--)
    if(uvPerPixel*terrainPageSize*2**level<=1.5)return level;
  return terrainPageMinLevel;
}
function tileAt(direction:Vec3,level:number):TerrainTileId|undefined{
  const uv=terrainFaceUv(direction);if(!uv)return;
  const n=2**level;
  return {face:uv.face,level,x:Math.min(n-1,Math.floor(uv.u*n)),y:Math.min(n-1,Math.floor(uv.v*n))};
}
export function terrainPageDemand(direction:Vec3,targetLevel=terrainPageLevel):TerrainTileId[]{
  const level=Math.max(terrainPageMinLevel,Math.min(terrainPageLevel,Math.floor(targetLevel)));
  if(!Number.isFinite(level))return [];
  const center=tileAt(direction,level);if(!center)return [];
  const n=2**level,result:TerrainTileId[]=[],keys=new Set<string>();
  function addPath(tile:TerrainTileId){
    const missing:TerrainTileId[]=[];
    for(let l=terrainPageMinLevel;l<=tile.level;l++){
      const shift=tile.level-l,id={face:tile.face,level:l,x:tile.x>>shift,y:tile.y>>shift};
      if(!keys.has(terrainTileKey(id)))missing.push(id);
    }
    if(result.length+missing.length>terrainPageSlots)return;
    for(const id of missing){result.push(id);keys.add(terrainTileKey(id));}
  }
  addPath(center);
  for(const [dx,dy] of [[-1,0],[1,0],[0,-1],[0,1],[-1,-1],[1,1],[-1,1],[1,-1]]){
    // Reproject across cube seams rather than dropping face neighbours.
    const direction=terrainCubeDirection(center.face,2*(center.x+dx+.5)/n-1,2*(center.y+dy+.5)/n-1);
    const neighbour=tileAt(direction,level);
    if(neighbour)addPath(neighbour);
  }
  return result;
}
export function terrainPageOffset(id:TerrainTileId){
  terrainTileKey(id);
  if(id.level<terrainPageMinLevel||id.level>terrainPageLevel)throw RangeError('Unexpected terrain page level');
  const row=2*terrainPageGrid-2**(id.level+1);
  return ((id.face*terrainPageFaceRows+row+id.y)*terrainPageGrid+id.x)*4;
}
type Entry={id:TerrainTileId;slot:number;used:number};
export class TerrainPageTable{
  readonly bytes=new Uint8Array(terrainPageGrid*terrainPageRows*4);
  private entries=new Map<string,Entry>();
  private clock=0;
  get count(){return this.entries.size;}
  has(id:TerrainTileId){return this.entries.has(terrainTileKey(id));}
  touch(id:TerrainTileId){const e=this.entries.get(terrainTileKey(id));if(e)e.used=++this.clock;}
  // Select a free slot or the least recently used non-demanded page.
  allocate(id:TerrainTileId,pinned:ReadonlySet<string>){
    const key=terrainTileKey(id),old=this.entries.get(key);
    if(old){this.touch(id);return old.slot;}
    const used=new Set([...this.entries.values()].map(e=>e.slot));
    for(let slot=0;slot<terrainPageSlots;slot++)if(!used.has(slot))return slot;
    let victim:Entry|undefined;
    for(const [k,e] of this.entries)if(!pinned.has(k)&&(!victim||e.used<victim.used))victim=e;
    if(!victim)return;
    this.bytes[terrainPageOffset(victim.id)]=0;this.entries.delete(terrainTileKey(victim.id));
    return victim.slot;
  }
  publish(id:TerrainTileId,slot:number){
    if(!Number.isInteger(slot)||slot<0||slot>=terrainPageSlots)throw RangeError('Invalid terrain page slot');
    for(const [key,entry] of this.entries)if(entry.slot===slot&&key!==terrainTileKey(id))throw Error('Terrain page slot already occupied');
    this.entries.set(terrainTileKey(id),{id,slot,used:++this.clock});
    this.bytes[terrainPageOffset(id)]=slot+1;
  }
  clear(){this.entries.clear();this.bytes.fill(0);this.clock=0;}
}
