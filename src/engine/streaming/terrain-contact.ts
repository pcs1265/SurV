import type {Vec3} from '../../space-scene';
import type {TerrainTileId} from './terrain-tiles';
import type {TerrainPatchMesh} from './terrain-mesh';

export interface TerrainContact {
  readonly tile:TerrainTileId;
  readonly radiusMeters:number;
  // Positive means above the rendered radial surface, not Euclidean
  // distance to the nearest triangle. No contact is returned outside it.
  readonly radialAltitudeMeters:number;
  readonly normal:Vec3;
  readonly pointMeters:Vec3;
}
const cross=(a:Vec3,b:Vec3):Vec3=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const dot=(a:Vec3,b:Vec3)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const sub=(a:Vec3,b:Vec3):Vec3=>[a[0]-b[0],a[1]-b[1],a[2]-b[2]];
function faceCoordinates(face:number,d:Vec3){
  const [x,y,z]=d;
  const [major,u,v]=face===0?[x,-z,-y]:face===1?[-x,z,-y]:
    face===2?[y,x,z]:face===3?[-y,x,-z]:face===4?[z,x,-y]:[-z,-x,-y];
  if(!(major>0))return;
  return [(u/major+1)*.5,(v/major+1)*.5] as const;
}

// Query the actual tessellated radial surface, not a second height
// approximation. A cube-face ray can only hit its own grid cell (or an
// adjacent cell due to Float32 edge quantization). Skirt triangles, when
// present, are excluded from the contact surface.
export function terrainPatchContact(id:TerrainTileId,mesh:TerrainPatchMesh,segments:number,bodyPoint:Vec3):TerrainContact|undefined{
  const distance=Math.hypot(...bodyPoint);
  if(!Number.isFinite(distance)||distance<=0||!Number.isInteger(segments)||segments<1)return;
  const d:Vec3=[bodyPoint[0]/distance,bodyPoint[1]/distance,bodyPoint[2]/distance];
  const uv=faceCoordinates(id.face,[d[2],-d[1],d[0]]);
  if(!uv)return;
  const grid=2**id.level,u=uv[0]*grid-id.x,v=uv[1]*grid-id.y;
  // The same face is allowed to own its closed boundary. A neighbouring
  // face may also return a hit there; the caller chooses the outermost.
  const tolerance=1e-6;
  if(u < -tolerance||u>1+tolerance||v < -tolerance||v>1+tolerance)return;
  const x=Math.min(segments-1,Math.max(0,Math.floor(u*segments)));
  const y=Math.min(segments-1,Math.max(0,Math.floor(v*segments)));
  const vertex=(i:number):Vec3=>[mesh.anchorMeters[0]+mesh.positions[i*3],mesh.anchorMeters[1]+mesh.positions[i*3+1],mesh.anchorMeters[2]+mesh.positions[i*3+2]];
  let best:TerrainContact|undefined;
  for(let cy=Math.max(0,y-1);cy<=Math.min(segments-1,y+1);cy++)for(let cx=Math.max(0,x-1);cx<=Math.min(segments-1,x+1);cx++){
    for(let triangle=0;triangle<2;triangle++){
      const i=(cy*segments+cx)*6+triangle*3;
      const a=vertex(mesh.indices[i]),b=vertex(mesh.indices[i+1]),c=vertex(mesh.indices[i+2]);
      const e1=sub(b,a),e2=sub(c,a),p=cross(d,e2),det=dot(e1,p);
      const area=Math.hypot(...e1)*Math.hypot(...e2);
      if(!Number.isFinite(det)||Math.abs(det)<=area*1e-12)continue;
      const fromA:Vec3=[-a[0],-a[1],-a[2]],s=dot(fromA,p)/det,q=cross(fromA,e1),t=dot(d,q)/det;
      if(s < -tolerance||t < -tolerance||s+t>1+tolerance)continue;
      const r=dot(e2,q)/det;
      if(!Number.isFinite(r)||r<=0||(best&&r<=best.radiusMeters))continue;
      const n=cross(e1,e2),length=Math.hypot(...n);
      if(!(length>0))continue;
      const sign=dot(n,d)<0?-1:1;
      best={tile:{...id},radiusMeters:r,radialAltitudeMeters:distance-r,
        normal:[n[0]*sign/length,n[1]*sign/length,n[2]*sign/length],
        pointMeters:[d[0]*r,d[1]*r,d[2]*r]};
    }
  }
  return best;
}
