import type {Vec3} from '../../space-scene';
import {metersPerSystemUnit} from '../coordinates/space-reference';

export interface ResidencyRange {
  readonly enterMeters:number;
  readonly exitMeters:number;
}
export interface ResidencyCandidate {
  readonly id:string;
  readonly position:Vec3;
  readonly offsetMeters?:Vec3;
  readonly radiusMeters:number;
  readonly range:ResidencyRange;
  readonly resident:boolean;
}

export function validateResidencyRange(range:ResidencyRange){
  if(!Number.isFinite(range.enterMeters)||!Number.isFinite(range.exitMeters)||
    range.enterMeters<=0||range.exitMeters<=range.enterMeters)
    throw new RangeError('Invalid streaming distance range');
}

// Distances are measured from the object's conservative bounding sphere.
// Evaluate the offset after subtracting the double-precision anchor.
// Do not add local metres to an astronomical absolute coordinate.
export function residencyDistance(candidate:ResidencyCandidate,observer:Vec3){
  const p=candidate.position,o=candidate.offsetMeters;
  return Math.max(0,Math.hypot(
    (p[0]-observer[0])*metersPerSystemUnit+(o?.[0]??0),
    (p[1]-observer[1])*metersPerSystemUnit+(o?.[1]??0),
    (p[2]-observer[2])*metersPerSystemUnit+(o?.[2]??0))-candidate.radiusMeters);
}

export function planLocalResidency(candidates:Iterable<ResidencyCandidate>,observer:Vec3,activationLimit=4){
  if(!Number.isSafeInteger(activationLimit)||activationLimit<1)throw new RangeError('Invalid streaming activation limit');
  const evict:string[]=[],enter:{id:string;distance:number}[]=[];
  for(const candidate of candidates){
    const distance=residencyDistance(candidate,observer);
    if(candidate.resident){
      if(distance>candidate.range.exitMeters)evict.push(candidate.id);
    }else if(distance<=candidate.range.enterMeters)enter.push({id:candidate.id,distance});
  }
  enter.sort((a,b)=>a.distance-b.distance||a.id.localeCompare(b.id));
  return {evict,activate:enter.slice(0,activationLimit).map(c=>c.id),pending:enter.length>activationLimit};
}
