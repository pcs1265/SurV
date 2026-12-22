import type {SpaceScene,Vec3} from '../../../space-scene';
import type {GalaxyFrame} from '../../../galaxy-camera';
import {ownMeshPose,sameMeshPose,validateSceneMesh,type MeshPose} from './local-mesh';

// Scene descriptions are plain data, with explicitly borrowed analytic
// orbit functions. Own all data (including compact typed-array profiles)
// across asynchronous preparation. Typed arrays are owned, not frozen;
// callbacks retain their original model and must be pure at a given time.
function own<T>(value:T,seen=new WeakMap<object,unknown>()):T {
  if(value===null||typeof value!=='object')return value;
  const old=seen.get(value);if(old!==undefined)return old as T;
  if(ArrayBuffer.isView(value)||value instanceof ArrayBuffer){
    const result=structuredClone(value);seen.set(value,result);return result;
  }
  if(Array.isArray(value)){
    const result:unknown[]=[];seen.set(value,result);
    for(const item of value)result.push(own(item,seen));
    return Object.freeze(result) as T;
  }
  if(Object.getPrototypeOf(value)!==Object.prototype&&Object.getPrototypeOf(value)!==null)
    throw new TypeError('Scene description must contain plain data');
  const result:Record<string,unknown>={};seen.set(value,result);
  for(const [key,item] of Object.entries(value))Object.defineProperty(result,key,{value:own(item,seen),enumerable:true});
  return Object.freeze(result) as T;
}
export function extractGalaxySnapshot(frame:GalaxyFrame){return own(frame);}

// Keep the latest transforms independent of the asynchronous asset
// preparation. A position received before readiness must not be lost,
// and context recovery starts from the last simulation state.
export class SceneInput {
  readonly world:SpaceScene;
  private readonly positions=new Map<string,Vec3>();
  private readonly meshPoses=new Map<string,MeshPose>();
  constructor(world:SpaceScene){
    this.world=own(world);
    for(const planet of this.world.planets){
      if(this.positions.has(planet.id))throw new Error('Duplicate scene entity: '+planet.id);
      this.positions.set(planet.id,planet.position);
    }
    for(const mesh of this.world.meshes??[]){
      validateSceneMesh(mesh);
      if(this.positions.has(mesh.id)||this.meshPoses.has(mesh.id))throw new Error('Duplicate scene entity: '+mesh.id);
      this.meshPoses.set(mesh.id,ownMeshPose(mesh));
    }
  }
  setPosition(id:string,position:Vec3){
    const previous=this.positions.get(id);
    if(!previous||previous.every((v,i)=>v===position[i]))return false;
    this.positions.set(id,Object.freeze([...position]) as Vec3);
    return true;
  }
  setMeshPose(id:string,pose:MeshPose){
    const previous=this.meshPoses.get(id);
    if(!previous)return undefined;
    const next=ownMeshPose(pose);
    if(sameMeshPose(previous,next))return undefined;
    this.meshPoses.set(id,next);
    return next;
  }
  applyMeshPoses(apply:(id:string,pose:MeshPose)=>void){
    for(const [id,pose] of this.meshPoses)apply(id,pose);
  }
  applyPositions(apply:(id:string,position:Vec3)=>void){
    for(const [id,position] of this.positions)apply(id,position);
  }
}
