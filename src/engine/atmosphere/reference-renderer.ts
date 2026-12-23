import type { Vec3 } from '../../space-scene';
import { phaseWeightedScattering } from './phase-functions';
import { integrateMediumRay, sampleMedium, visibleAtmosphereSegment,
  type AtmosphereVolume, type GasOpticalProperties, type RayIntegral } from './volume';

export interface ReferenceLight {
  // Direction from the sample towards a distant star, body-fixed.
  direction: Vec3;
  irradiance: Vec3;
}
const dot=(a:Vec3,b:Vec3)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
function unit(v:Vec3):Vec3 {
  const n=Math.hypot(...v);
  if(!Number.isFinite(n)||n<=0) throw new RangeError('Invalid light or view direction');
  return [v[0]/n,v[1]/n,v[2]/n];
}
// Visibility and direct transmission to a star. The same medium is used
// for view and light rays, so particles cast shadows without another mask.
export function referenceLightTransmission(volume:AtmosphereVolume, gas:GasOpticalProperties,
  positionM:Vec3, lightDirection:Vec3, maxStepM:number):Vec3 {
  const d=unit(lightDirection),r=volume.profile.input.radiusM;
  const along=dot(positionM,d);
  const closest=Math.hypot(positionM[0]-along*d[0],positionM[1]-along*d[1],positionM[2]-along*d[2]);
  if(Math.hypot(...positionM)<r||(along<0&&closest<r)) return [0,0,0];
  const segment=visibleAtmosphereSegment(volume,positionM,d);
  if(!segment) return [1,1,1];
  return integrateMediumRay(positionM,d,segment[0],segment[1],maxStepM,p=>sampleMedium(volume,gas,p)).transmission;
}
export interface ReferenceRayOptions {
  viewStepM:number;
  lightStepM:number;
  lights:readonly ReferenceLight[];
}
// CPU single-scattering reference with separate molecular and particle
// phase terms. No multiple scattering or thermal/auroral emission.
// Output is linear radiance and RGB transmittance, not display color.
export function traceReferenceAtmosphere(volume:AtmosphereVolume,gas:GasOpticalProperties,
  originM:Vec3,direction:Vec3,options:ReferenceRayOptions):RayIntegral {
  if(!Number.isFinite(options.viewStepM)||options.viewStepM<=0||
     !Number.isFinite(options.lightStepM)||options.lightStepM<=0)
    throw new RangeError('Invalid ray step');
  const lights=options.lights.map(l=>{
    if(!l.irradiance.every(x=>Number.isFinite(x)&&x>=0)) throw new RangeError('Invalid irradiance');
    return {direction:unit(l.direction),irradiance:l.irradiance};
  });
  const view=unit(direction);
  const segment=visibleAtmosphereSegment(volume,originM,direction);
  if(!segment) return {transmission:[1,1,1],radiance:[0,0,0],samples:0};
  return integrateMediumRay(originM,direction,segment[0],segment[1],options.viewStepM,
    p=>sampleMedium(volume,gas,p),(p,m)=>{
      const source:[number,number,number]=[...m.emission];
      if(m.scattering.every(x=>x===0)) return source;
      for(const l of lights){
        const through=referenceLightTransmission(volume,gas,p,l.direction,options.lightStepM);
        const scatter=phaseWeightedScattering(m,dot(view,l.direction));
        for(let c=0;c<3;c++) source[c]+=scatter[c]*l.irradiance[c]*through[c];
      }
      return source;
    });
}
export function compositeReferenceRay(ray:RayIntegral,background:Vec3):Vec3 {
  return [ray.radiance[0]+ray.transmission[0]*background[0],
    ray.radiance[1]+ray.transmission[1]*background[1],
    ray.radiance[2]+ray.transmission[2]*background[2]];
}
