import type {Vec3} from '../../../space-scene';

export interface OpticalSegment {
  readonly radiance:Vec3;
  readonly transmission:Vec3;
}
// Composition order is near to far. No scalar-alpha approximation:
// transmission is wavelength dependent and scattering is additive.
export function composeTransport(near:OpticalSegment,far:OpticalSegment):OpticalSegment{
  const a=near.radiance,t=near.transmission,b=far.radiance,u=far.transmission;
  return {radiance:[a[0]+t[0]*b[0],a[1]+t[1]*b[1],a[2]+t[2]*b[2]],
    transmission:[t[0]*u[0],t[1]*u[1],t[2]*u[2]]};
}
export function applyTransport(segment:OpticalSegment,background:Vec3):Vec3{
  const a=segment.radiance,t=segment.transmission;
  return [a[0]+t[0]*background[0],a[1]+t[1]*background[1],a[2]+t[2]*background[2]];
}

export interface SphereCaster {position:Vec3;radius:number;}
// Same projected circular-disk model as eclipse.ts, evaluated at the
// receiver centre for small local objects. The product over blockers
// retains the existing approximation for overlapping silhouettes.
export function visibleDiskFraction(impact:number,blocker:number,source:number){
  if(blocker<=0)return 1;
  if(source<=0)return impact<blocker?0:1;
  if(impact>=blocker+source)return 1;
  if(impact<=Math.abs(blocker-source))return blocker>=source?0:1-(blocker/source)**2;
  const x=.5*(impact*impact+(source-blocker)*(source+blocker))/impact,y=impact-x;
  const h=Math.sqrt(Math.max(0,(source-x)*(source+x)));
  const area=source*source*Math.atan2(h,x)+blocker*blocker*Math.atan2(h,y)-impact*h;
  return Math.max(0,Math.min(1,1-area/(Math.PI*source*source)));
}
export function stellarVisibility(receiver:Vec3,offset:Vec3,light:SphereCaster,casters:readonly SphereCaster[]){
  const x=light.position[0]-receiver[0]-offset[0],y=light.position[1]-receiver[1]-offset[1],z=light.position[2]-receiver[2]-offset[2];
  const distance=Math.hypot(x,y,z);
  if(distance<=light.radius||distance===0)return 1;
  const ax=x/distance,ay=y/distance,az=z/distance;
  let visibility=1;
  for(const caster of casters){
    const dx=caster.position[0]-receiver[0]-offset[0],dy=caster.position[1]-receiver[1]-offset[1],dz=caster.position[2]-receiver[2]-offset[2];
    if(Math.hypot(dx,dy,dz)<caster.radius)return 0;
    const depth=dx*ax+dy*ay+dz*az;
    if(depth<=0||depth>=distance)continue;
    const impact=Math.hypot(dy*az-dz*ay,dz*ax-dx*az,dx*ay-dy*ax);
    visibility*=visibleDiskFraction(impact,caster.radius,depth*light.radius/distance);
    if(visibility===0)break;
  }
  return visibility;
}
