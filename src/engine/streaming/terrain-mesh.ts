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
export function terrainPatchCounts(segments:number,skirt=false){
  return {vertices:(segments+1)**2+(skirt?4*segments:0),indices:segments**2*6+(skirt?4*segments*6:0)};
}
export function createTerrainPatchMesh(tile:TerrainHeightPayload,coreSize:number,gutter:number,radiusMeters:number,segments=32,skirt=false):TerrainPatchMesh{
  if(!Number.isFinite(radiusMeters)||radiusMeters<=0||!Number.isInteger(segments)||segments<1||segments>256)
    throw RangeError('Invalid terrain mesh dimensions');
  const heightAt=createTerrainHeightField(tile,coreSize,gutter);
  const center=direction(tile.id,.5,.5),anchorMeters:Vec3=[center[0]*radiusMeters,center[1]*radiusMeters,center[2]*radiusMeters];
  const width=segments+1,counts=terrainPatchCounts(segments,skirt),positions=new Float32Array(counts.vertices*3),indices=new Uint32Array(counts.indices);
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
  if(skirt){
    // Visual closure between a displaced patch and the reference sphere.
    // Preserve all physical surface vertices/triangles. The skirt is
    // appended, never consulted by terrainPatchContact. A small inward
    // margin crosses the close-range reference sphere's tessellation.
    const boundary:number[]=[];
    for(let i=0;i<segments;i++)boundary.push(i*width);
    for(let i=0;i<segments;i++)boundary.push(segments*width+i);
    for(let i=0;i<segments;i++)boundary.push((segments-i)*width+segments);
    for(let i=0;i<segments;i++)boundary.push(segments-i);
    const lowerStart=width*width;
    for(let i=0;i<boundary.length;i++){
      const top=boundary[i],x=top%width,y=Math.floor(top/width),n=direction(tile.id,x/segments,y/segments);
      for(let axis=0;axis<3;axis++)positions[(lowerStart+i)*3+axis]=n[axis]*radiusMeters*.998-anchorMeters[axis];
      const next=(i+1)%boundary.length,a=top,b=boundary[next],c=lowerStart+i,d=lowerStart+next;
      indices.set([b,a,c,b,c,d],k);k+=6;
    }
  }
  return {anchorMeters,positions,indices};
}
