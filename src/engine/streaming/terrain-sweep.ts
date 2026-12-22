import type {Vec3} from '../../space-scene';
import type {PointSweep} from '../physics/point-motion';
import type {TerrainPatchMesh} from './terrain-mesh';
import type {TerrainTileId} from './terrain-tiles';
import {terrainPatchContact} from './terrain-contact';

export interface TerrainSweepPatch {readonly id:TerrainTileId;readonly mesh:TerrainPatchMesh;readonly segments:number;}
export type TerrainSweep=Exclude<PointSweep,{status:'hit'}>|(Extract<PointSweep,{status:'hit'}>&{tile:TerrainTileId});
const sub=(a:Vec3,b:Vec3):Vec3=>[a[0]-b[0],a[1]-b[1],a[2]-b[2]];
const dot=(a:Vec3,b:Vec3)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const cross=(a:Vec3,b:Vec3):Vec3=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const along=(a:Vec3,d:Vec3,t:number):Vec3=>[a[0]+d[0]*t,a[1]+d[1]*t,a[2]+d[2]*t];
function faceVector(face:number,p:Vec3):Vec3{
  const [x,y,z]=[p[2],-p[1],p[0]];
  return face===0?[x,-z,-y]:face===1?[-x,z,-y]:face===2?[y,x,z]:
    face===3?[-y,x,-z]:face===4?[z,x,-y]:[-z,-x,-y];
}
type Interval={start:number;end:number;patch:TerrainSweepPatch};
// Each tile is a convex cone. Clip the entire segment against the four
// angular planes and positive face axis; endpoints alone are insufficient
// when crossing multiple tiles or a gap in resident coverage.
function clip(patch:TerrainSweepPatch,a:Vec3,b:Vec3):Interval|undefined{
  const {face,level,x,y}=patch.id,n=2**level;
  const loU=2*x/n-1,hiU=2*(x+1)/n-1,loV=2*y/n-1,hiV=2*(y+1)/n-1;
  const planes=(p:Vec3)=>{
    const [m,u,v]=faceVector(face,p);
    return [m,u-loU*m,hiU*m-u,v-loV*m,hiV*m-v];
  };
  const start=planes(a),end=planes(b);
  let lo=0,hi=1;
  for(let i=0;i<start.length;i++){
    const f=start[i],g=end[i];
    if(f<0&&g<0)return;
    if(f<0)lo=Math.max(lo,f/(f-g));
    else if(g<0)hi=Math.min(hi,f/(f-g));
    if(lo>hi)return;
  }
  return {start:lo,end:hi,patch};
}
function cellRange(id:TerrainTileId,segments:number,a:Vec3,b:Vec3){
  const n=2**id.level,uv=(p:Vec3)=>{
    const [m,u,v]=faceVector(id.face,p);
    return m>0?[(u/m*.5+.5)*n-id.x,(v/m*.5+.5)*n-id.y]:undefined;
  };
  const start=uv(a),end=uv(b);
  if(!start||!end)return [0,segments-1,0,segments-1];
  const lower=(i:number)=>Math.max(0,Math.min(segments-1,Math.floor(Math.min(start[i],end[i])*segments)-1));
  const upper=(i:number)=>Math.max(0,Math.min(segments-1,Math.floor(Math.max(start[i],end[i])*segments)+1));
  return [lower(0),upper(0),lower(1),upper(1)];
}
function intersect(interval:Interval,from:Vec3,delta:Vec3,limit:number){
  const {patch:{id,mesh,segments},start,end}=interval;
  const finish=Math.min(end,limit);
  if(finish<start)return;
  const [x0,x1,y0,y1]=cellRange(id,segments,along(from,delta,start),along(from,delta,finish));
  // Work in local patch metres to avoid subtracting astronomical positions
  // during every triangle test. Ignore the appended visual skirt indices.
  const origin=sub(from,mesh.anchorMeters);
  const vertex=(i:number):Vec3=>[mesh.positions[i*3],mesh.positions[i*3+1],mesh.positions[i*3+2]];
  let best:Extract<TerrainSweep,{status:'hit'}>|undefined;
  for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++)for(let tri=0;tri<2;tri++){
    const i=(y*segments+x)*6+tri*3;
    const a=vertex(mesh.indices[i]),b=vertex(mesh.indices[i+1]),c=vertex(mesh.indices[i+2]);
    const e1=sub(b,a),e2=sub(c,a),p=cross(delta,e2),det=dot(e1,p);
    const scale=Math.hypot(...delta)*Math.hypot(...e1)*Math.hypot(...e2);
    // Only inward crossings of the outward-facing surface block motion.
    if(!(det>scale*1e-12))continue;
    const s=sub(origin,a),u=dot(s,p)/det,q=cross(s,e1),v=dot(delta,q)/det;
    if(u < -1e-7||v < -1e-7||u+v>1+1e-7)continue;
    const t=dot(e2,q)/det;
    if(t<Math.max(0,start)-1e-10||t>finish+1e-10||(best&&t>=best.fraction))continue;
    const n=cross(e1,e2),len=Math.hypot(...n);
    if(!(len>0))continue;
    const fraction=Math.max(0,Math.min(1,t));
    best={status:'hit',fraction,tile:{...id},pointMeters:along(from,delta,fraction),normal:[n[0]/len,n[1]/len,n[2]/len]};
  }
  return best;
}

// Clear is returned only when resident angular coverage spans the whole
// segment. A known hit is valid only before the first uncovered interval.
// This is a stationary-body point sweep, not a volume or rotating-body CCD.
export function sweepTerrainPatches(patches:readonly TerrainSweepPatch[],from:Vec3,to:Vec3):TerrainSweep{
  if(![...from,...to].every(Number.isFinite)||Math.hypot(...from)===0)return {status:'unavailable'};
  const delta=sub(to,from);
  const intervals=patches.map(p=>clip(p,from,to)).filter((p):p is Interval=>p!==undefined).sort((a,b)=>a.start-b.start||b.end-a.end);
  let coverage=0,started=false;
  for(const interval of intervals){
    if(interval.start>coverage+1e-12)break;
    started=true;coverage=Math.max(coverage,interval.end);
  }
  if(!started)return {status:'unavailable'};
  // Initial penetration is handled explicitly instead of allowing a
  // segment starting below the surface to escape unnoticed.
  let initial:ReturnType<typeof terrainPatchContact>;
  for(const i of intervals){
    if(i.start>1e-12)break;
    const hit=terrainPatchContact(i.patch.id,i.patch.mesh,i.patch.segments,from);
    if(hit&&(!initial||hit.radiusMeters>initial.radiusMeters))initial=hit;
  }
  if(!initial)return {status:'unavailable'};
  if(initial.radialAltitudeMeters< -1e-6)return {status:'hit',fraction:0,tile:initial.tile,pointMeters:initial.pointMeters,normal:initial.normal};
  if(Math.hypot(...delta)===0)return {status:'clear'};
  let best:Extract<TerrainSweep,{status:'hit'}>|undefined;
  for(const interval of intervals){
    if(interval.start>coverage+1e-12)break;
    const hit=intersect(interval,from,delta,Math.min(coverage,best?.fraction??1));
    if(hit&&(!best||hit.fraction<best.fraction))best=hit;
  }
  return best??(coverage>=1-1e-12?{status:'clear'}:{status:'unavailable'});
}
