import type {Vec3} from '../../space-scene';
import {terrainRelief} from '../../terrain';
import {terrainCubeDirection,terrainTileRegion,type TerrainTileId} from './terrain-tiles';

export interface TerrainHeightPayload{
  readonly id:TerrainTileId;
  readonly size:number;
  readonly surface:Uint16Array;
}
export interface TerrainPatchMesh{
  // Body-fixed, double precision anchor in metres. Vertices retain
  // local offsets rather than quantizing the planet's absolute radius.
  readonly anchorMeters:Vec3;
  readonly positions:Float32Array;
  readonly indices:Uint32Array;
}
function halfValue(bits:number){
  const exponent=(bits>>10)&31,fraction=bits&1023;
  const magnitude=exponent===0?fraction*2**-24:exponent===31?NaN:(1+fraction/1024)*2**(exponent-15);
  return bits&0x8000?-magnitude:magnitude;
}
export function createTerrainHeightField(tile:TerrainHeightPayload,coreSize:number,gutter:number){
  terrainTileRegion(tile.id,coreSize);
  if(!Number.isInteger(gutter)||gutter<1||gutter>4||tile.size!==coreSize+2*gutter||
    tile.surface.length!==tile.size*tile.size*4)throw RangeError('Invalid terrain height payload');
  const heights=new Float32Array(tile.size*tile.size);
  for(let i=0;i<heights.length;i++){
    const h=halfValue(tile.surface[i*4+3]);
    if(!Number.isFinite(h)||h<0||h>1)throw RangeError('Invalid normalized terrain height');
    heights[i]=h;
  }
  return (u:number,v:number)=>{
    if(!Number.isFinite(u)||!Number.isFinite(v)||u<0||u>1||v<0||v>1)throw RangeError('Invalid terrain sample coordinate');
    // Exact texel-centre convention of the GPU gutter sampler.
    const x=gutter+u*coreSize-.5,y=gutter+v*coreSize-.5;
    const ix=Math.floor(x),iy=Math.floor(y),fx=x-ix,fy=y-iy,k=iy*tile.size+ix;
    const a=heights[k]+(heights[k+1]-heights[k])*fx;
    const b=heights[k+tile.size]+(heights[k+tile.size+1]-heights[k+tile.size])*fx;
    return a+(b-a)*fy;
  };
}
function direction(id:TerrainTileId,u:number,v:number):Vec3{
  const grid=2**id.level;
  const [x,y,z]=terrainCubeDirection(id.face,2*(id.x+u)/grid-1,2*(id.y+v)/grid-1);
  // Inverse of the surface shader's body-to-texture transform.
  return [z,-y,x];
}
export function createTerrainPatchMesh(tile:TerrainHeightPayload,coreSize:number,gutter:number,radiusMeters:number,segments=32):TerrainPatchMesh{
  if(!Number.isFinite(radiusMeters)||radiusMeters<=0||!Number.isInteger(segments)||segments<1||segments>256)
    throw RangeError('Invalid terrain mesh dimensions');
  const heightAt=createTerrainHeightField(tile,coreSize,gutter);
  const center=direction(tile.id,.5,.5),anchorMeters:Vec3=[center[0]*radiusMeters,center[1]*radiusMeters,center[2]*radiusMeters];
  const width=segments+1,positions=new Float32Array(width*width*3),indices=new Uint32Array(segments*segments*6);
  for(let y=0;y<width;y++)for(let x=0;x<width;x++){
    const u=x/segments,v=y/segments,n=direction(tile.id,u,v),height=heightAt(u,v)*terrainRelief.heightScale;
    const r=radiusMeters*(1+height),k=(y*width+x)*3;
    for(let axis=0;axis<3;axis++)positions[k+axis]=n[axis]*r-anchorMeters[axis];
  }
  let k=0;
  for(let y=0;y<segments;y++)for(let x=0;x<segments;x++){
    const i=y*width+x;
    // Cube face coordinates increase downward; reverse the winding.
    indices.set([i,i+width,i+1,i+1,i+width,i+width+1],k);k+=6;
  }
  return {anchorMeters,positions,indices};
}
