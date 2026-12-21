import {earthRadiusKm} from '../../stellar-system';
import {createReferenceFrame,transformPoint,type Position3,type ReferenceFrame} from './reference-frame';

// Keep the current astronomical distance convention (Earth equatorial
// radius in local scene units) at the application/backend boundary.
export const metersPerLightYear=9_460_730_472_580_800;
export const metersPerSystemUnit=earthRadiusKm*1000;
export const galaxyReference=createReferenceFrame('galaxy',metersPerLightYear);
const frames=new WeakMap<Position3,ReferenceFrame>();
export function systemReference(origin:Position3){
  const old=frames.get(origin);
  if(old&&old.origin.every((v,i)=>v===origin[i]))return old;
  const frame=createReferenceFrame('stellar-system',metersPerSystemUnit,galaxyReference,origin);
  frames.set(origin,frame);
  return frame;
}
export function systemToGalaxy(position:Position3,origin:Position3):Position3 {
  return transformPoint(position,systemReference(origin),galaxyReference);
}
export function galaxyToSystem(position:Position3,origin:Position3):Position3 {
  return transformPoint(position,galaxyReference,systemReference(origin));
}
