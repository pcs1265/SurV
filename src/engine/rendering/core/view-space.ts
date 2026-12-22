import type {Vec3} from '../../../space-scene';
import {metersPerSystemUnit} from '../../coordinates/space-reference';

// Keep the local offset independent of the astronomical anchor. Adding
// centimetres to a distant system coordinate first would lose precision.
export function relativeSystemPosition(anchor:Vec3,observer:Vec3,offsetMeters:Vec3=[0,0,0]):Vec3 {
  return [anchor[0]-observer[0]+offsetMeters[0]/metersPerSystemUnit,
    anchor[1]-observer[1]+offsetMeters[1]/metersPerSystemUnit,
    anchor[2]-observer[2]+offsetMeters[2]/metersPerSystemUnit];
}

// Standard WebGL clip-depth contract used by both analytic planet
// proxies and regular meshes. Matrix is column-major, view Z negative.
export function windowDepth(viewZ:number,projection:ArrayLike<number>){
  return .5+.5*(projection[10]*viewZ+projection[14])/(projection[11]*viewZ+projection[15]);
}
export function viewZFromWindowDepth(depth:number,projection:ArrayLike<number>){
  const ndc=2*depth-1;
  return (projection[14]-ndc*projection[15])/(ndc*projection[11]-projection[10]);
}
