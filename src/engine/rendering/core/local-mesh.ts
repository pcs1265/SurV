import type {Vec3} from '../../../space-scene';
import type {Rotation4} from '../../coordinates/reference-frame';
import {validateResidencyRange,type ResidencyRange} from '../../streaming/local-residency';
import {validateMeshAsset,type MeshAsset,type LoadedTriangles} from '../../streaming/mesh-assets';

export type InlineMeshGeometry =
  | {readonly kind:'box';readonly sizeMeters:Vec3}
  | {readonly kind:'sphere';readonly radiusMeters:number}
  | {readonly kind:'triangles';readonly positions:readonly number[];readonly indices:readonly number[]};
export type MeshGeometry=InlineMeshGeometry|MeshAsset;
export type ResidentMeshGeometry=InlineMeshGeometry|LoadedTriangles;
export interface SurfaceMaterial {
  readonly baseColor:Vec3;
  readonly roughness:number;
  readonly metallic:number;
  // Linear radiance in the same reference units as planetary surfaces.
  readonly emission?:Vec3;
}
export interface MeshPose {
  // Anchor in the current system's units; small local offsets stay in
  // metres until after the camera-relative subtraction.
  readonly position:Vec3;
  readonly offsetMeters?:Vec3;
  readonly rotation?:Rotation4;
}
export interface SceneMesh extends MeshPose {
  readonly id:string;
  readonly geometry:MeshGeometry;
  readonly material:SurfaceMaterial;
  // Opt-in proximity residency. Omit for always-resident objects.
  readonly streaming?:ResidencyRange;
}
const zero:Vec3=[0,0,0],identity:Rotation4=[0,0,0,1];
function finiteVector(v:readonly number[],size:number){
  return v.length===size&&v.every(Number.isFinite);
}
export function ownMeshPose(pose:MeshPose):MeshPose {
  const position=pose.position,offset=pose.offsetMeters??zero,q=pose.rotation??identity;
  const length=Math.hypot(...q);
  if(!finiteVector(position,3)||!finiteVector(offset,3)||!finiteVector(q,4)||!Number.isFinite(length)||length===0)
    throw new RangeError('Invalid mesh pose');
  return Object.freeze({position:Object.freeze([...position]) as Vec3,
    offsetMeters:Object.freeze([...offset]) as Vec3,
    rotation:Object.freeze(q.map(v=>v/length)) as unknown as Rotation4});
}
export function sameMeshPose(a:MeshPose,b:MeshPose){
  return a.position.every((v,i)=>v===b.position[i])
    &&(a.offsetMeters??zero).every((v,i)=>v===(b.offsetMeters??zero)[i])
    &&(a.rotation??identity).every((v,i)=>v===(b.rotation??identity)[i]);
}
export function validateSceneMesh(mesh:SceneMesh){
  if(!mesh.id)throw new RangeError('Mesh requires an id');
  ownMeshPose(mesh);
  if(mesh.streaming)validateResidencyRange(mesh.streaming);
  const g=mesh.geometry,m=mesh.material;
  if(g.kind==='box'){
    if(!finiteVector(g.sizeMeters,3)||g.sizeMeters.some(v=>v<=0))throw new RangeError('Invalid box dimensions');
  }else if(g.kind==='sphere'){
    if(!Number.isFinite(g.radiusMeters)||g.radiusMeters<=0)throw new RangeError('Invalid sphere radius');
  }else if(g.kind==='triangles'){
    if(g.positions.length<9||g.positions.length%3||!g.positions.every(Number.isFinite)
      ||g.indices.length<3||g.indices.length%3
      ||g.indices.some(i=>!Number.isInteger(i)||i<0||i>=g.positions.length/3))throw new RangeError('Invalid triangle mesh');
  }else if(g.kind==='asset'){
    validateMeshAsset(g);
    if(!mesh.streaming)throw new RangeError('External mesh assets require a streaming range');
  }else throw new RangeError('Unsupported mesh geometry');
  if(!finiteVector(m.baseColor,3)||m.baseColor.some(v=>v<0||v>1)
    ||!Number.isFinite(m.roughness)||m.roughness<0||m.roughness>1
    ||!Number.isFinite(m.metallic)||m.metallic<0||m.metallic>1
    ||m.emission&&(!finiteVector(m.emission,3)||m.emission.some(v=>v<0)))throw new RangeError('Invalid surface material');
}
