// All CPU coordinates are doubles. A child origin is expressed in its
// parent's units; rotation maps child axes into parent axes (xyzw).
export type Position3 = readonly [number,number,number];
export type Rotation4 = readonly [number,number,number,number];
export interface ReferenceFrame {
  readonly id: string;
  readonly parent?: ReferenceFrame;
  readonly origin: Position3;
  readonly rotation: Rotation4;
  readonly metersPerUnit: number;
}
const zero:Position3=[0,0,0],identity:Rotation4=[0,0,0,1];
export function createReferenceFrame(id:string,metersPerUnit:number,parent?:ReferenceFrame,
  origin:Position3=zero,rotation:Rotation4=identity):ReferenceFrame {
  const length=Math.hypot(...rotation);
  if(!id||!Number.isFinite(metersPerUnit)||metersPerUnit<=0||
    !origin.every(Number.isFinite)||!Number.isFinite(length)||length===0)throw new RangeError('Invalid reference frame');
  if(!parent&&origin.some(v=>v!==0))throw new RangeError('Root origin must be zero');
  return Object.freeze({id,parent,metersPerUnit,origin:Object.freeze([...origin]) as Position3,
    rotation:Object.freeze(rotation.map(v=>v/length)) as unknown as Rotation4});
}
export function convertDistance(value:number,fromMetersPerUnit:number,toMetersPerUnit:number){
  return value*(fromMetersPerUnit/toMetersPerUnit);
}
function rotate(v:Position3,q:Rotation4):Position3 {
  const [x,y,z,w]=q,[a,b,c]=v;
  const tx=2*(y*c-z*b),ty=2*(z*a-x*c),tz=2*(x*b-y*a);
  return [a+w*tx+y*tz-z*ty,b+w*ty+z*tx-x*tz,c+w*tz+x*ty-y*tx];
}
function toParent(p:Position3,f:ReferenceFrame):Position3 {
  const ratio=f.metersPerUnit/f.parent!.metersPerUnit;
  const v=rotate(p,f.rotation);
  return [f.origin[0]+v[0]*ratio,f.origin[1]+v[1]*ratio,f.origin[2]+v[2]*ratio];
}
function fromParent(p:Position3,f:ReferenceFrame):Position3 {
  const ratio=f.parent!.metersPerUnit/f.metersPerUnit;
  const [x,y,z,w]=f.rotation;
  return rotate([(p[0]-f.origin[0])*ratio,(p[1]-f.origin[1])*ratio,(p[2]-f.origin[2])*ratio],[-x,-y,-z,w]);
}
// Transform through the nearest common ancestor, never through a flattened
// galactic position. Keep local coordinates small by choosing a shared
// regional parent; separate sibling origins already rounded in a huge
// parent cannot be recovered by this operation.
export function transformPoint(point:Position3,source:ReferenceFrame,target:ReferenceFrame):Position3 {
  if(source===target)return [...point];
  if(source.parent===target)return toParent(point,source);
  if(target.parent===source)return fromParent(point,target);
  const ancestors=new Set<ReferenceFrame>();
  for(let f:ReferenceFrame|undefined=source;f;f=f.parent)ancestors.add(f);
  const descent:ReferenceFrame[]=[];
  let common:ReferenceFrame|undefined=target;
  while(common&&!ancestors.has(common)){descent.push(common);common=common.parent;}
  if(!common)throw new Error('Disconnected reference frames');
  let result=point;
  for(let f=source;f!==common;f=f.parent!)result=toParent(result,f);
  for(let i=descent.length-1;i>=0;i--)result=fromParent(result,descent[i]);
  return result;
}
