import type {Vec3} from '../../space-scene';
export type PointSweep =
  | {status:'clear'}
  | {status:'unavailable'}
  | {status:'hit';fraction:number;pointMeters:Vec3;normal:Vec3};
export interface PointMotion {readonly positionMeters:Vec3;readonly velocityMetersPerSecond:Vec3;}

// Semi-implicit Euler with a continuous sweep over the actual proposed
// step. On impact, stop at the hit and remove inward normal velocity.
// Remaining substep time is conservatively discarded on impact only;
// tangential motion resumes next tick. This is not a rigid-body solver.
export function stepPointMotion(state:PointMotion,acceleration:Vec3,dt:number,
  sweep:(from:Vec3,to:Vec3)=>PointSweep){
  if(!Number.isFinite(dt)||dt<=0||![...state.positionMeters,...state.velocityMetersPerSecond,...acceleration].every(Number.isFinite))
    throw new RangeError('Invalid point motion');
  const velocity=state.velocityMetersPerSecond.map((v,i)=>v+acceleration[i]*dt) as unknown as Vec3;
  const next=state.positionMeters.map((v,i)=>v+velocity[i]*dt) as unknown as Vec3;
  if(![...velocity,...next].every(Number.isFinite))throw new RangeError('Point motion overflow');
  const contact=sweep(state.positionMeters,next);
  if(contact.status==='unavailable')return {state,contact,advanced:false};
  if(contact.status==='clear')return {state:{positionMeters:next,velocityMetersPerSecond:velocity},contact,advanced:true};
  const n=contact.normal,vn=velocity[0]*n[0]+velocity[1]*n[1]+velocity[2]*n[2];
  const corrected=velocity.map((v,i)=>v-Math.min(0,vn)*n[i]) as unknown as Vec3;
  return {state:{positionMeters:contact.pointMeters,velocityMetersPerSecond:corrected},contact,advanced:true};
}
