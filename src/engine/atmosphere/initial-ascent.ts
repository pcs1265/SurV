import { noise } from '../../spherical-noise';
import type { CloudSphere } from '../../cloud-sphere';

// Parameterized synoptic initial condition, not a solved wind field.
// A signed, area-balanced disturbance separates ascent from subsidence.
// Rotation sets a characteristic horizontal scale through the Rhines length.
// No optical opacity or target colour enters this field.
export function initialAscentActivity(mesh:CloudSphere,radiusM:number,rotationHours:number,gasConstant:number,contrastK:number,seed:number){
  if(![radiusM,rotationHours,gasConstant].every(x=>Number.isFinite(x)&&x>0)||!Number.isFinite(contrastK)||contrastK<0||!Number.isFinite(seed))
    throw new RangeError('Invalid ascent initialization');
  const omega=2*Math.PI/(rotationHours*3600),wind=Math.sqrt(gasConstant*Math.max(1,contrastK))*.17;
  const scale=Math.min(mesh.n*.65,Math.max(1.5,Math.sqrt(2*omega*radiusM/wind)*.35));
  const field=Float64Array.from(mesh.points,([x,y,z])=>{
    const warp=noise(x*scale*.45,y*scale*.45,z*scale*.45,seed+31)-.5;
    const broad=noise(x*scale+.6*warp,y*scale-.4*warp,z*scale+.3*warp,seed+83);
    const fine=noise(x*scale*1.8,y*scale*1.8,z*scale*1.8,seed+217);
    return .82*broad+.18*fine;
  });
  const area=mesh.area.reduce((a,b)=>a+b,0);
  const mean=field.reduce((sum,x,i)=>sum+x*mesh.area[i],0)/area;
  const sigma=Math.max(1e-8,Math.sqrt(field.reduce((sum,x,i)=>sum+(x-mean)**2*mesh.area[i],0)/area));
  // Smooth positive branch; subsiding cells have exactly zero plume fraction.
  // Amplitude and horizontal spectrum remain reduced closure parameters.
  return Float64Array.from(field,x=>{
    const a=Math.min(1,Math.max(0,(x-mean)/sigma));
    return a*a*(3-2*a);
  });
}
