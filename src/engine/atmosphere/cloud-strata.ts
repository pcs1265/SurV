import { parcelOrigin,type Vortex } from '../../atmospheric-vortices';
import { zonalFlow } from '../../zonal-flow';
import type { PhysicalSurface } from '../../planet-formation';
import type { OpticalVolumeAtlas } from './optical-atlas';
import { traceSpectrum } from './trace-absorber';
import { buildVerticalOpticalColumns } from './vertical-columns';

export interface CloudStrata {
  scatter:Float32Array;
  trace?:Float32Array;
  radii:Float32Array;
  scaleHeight:number;
}

export function separateCloudStrata(a:OpticalVolumeAtlas,scaleHeight:number,trace?:Float32Array):CloudStrata{
  const scatter=new Float32Array(a.width*a.height*a.depth);
  const gas=a.gasExtinction=new Float32Array(scatter.length*3);
  for(let i=0;i<scatter.length;i++){
    // All current condensates have grey Q=2 and the same HG moment.
    scatter[i]=Math.max(0,a.scattering[4*i+1]-a.rayleighScattering[4*i+1]);
    for(let c=0;c<3;c++)gas[i*3+c]=Math.max(0,a.extinction[i*4+c]-scatter[i]-(trace?.[i]??0)*traceSpectrum[c]);
  }
  return {scatter,trace,radii:a.radii,scaleHeight};
}

export function applyCloudStrata(a:OpticalVolumeAtlas,frame:Pick<CloudStrata,'scatter'|'trace'>){
  const gas=a.gasExtinction;
  if(!gas)throw new Error('Missing molecular extinction');
  const {scatter,trace}=frame;
  for(let i=0;i<scatter.length;i++){
    const cloud=scatter[i],tag=trace?.[i]??0;
    for(let c=0;c<3;c++){
      const j=i*4+c;
      a.scattering[j]=a.rayleighScattering[j]+cloud;
      a.extinction[j]=Math.max(a.scattering[j],gas[i*3+c]+cloud+tag*traceSpectrum[c]);
      a.particleMoment[j]=.75*cloud;
    }
  }
  a.verticalColumns=buildVerticalOpticalColumns(a,a.verticalColumns);
}

// Pressure-height shear with a finite mixing time. A persistent mean drift
// carries each level while the differential displacement stays bounded.
export function layerDrift(model:PhysicalSurface,seconds:number){
  const flow=zonalFlow(model);
  const travel=flow.drift*seconds/3600;
  const coupling=1-.85*model.body.transmission;
  const shear=flow.coherence*coupling*Math.sin(2*Math.PI*travel*flow.waveNumber)/(2*Math.PI*flow.waveNumber);
  return (y:number,scaleHeights:number)=>{
    const speed=coupling*(.55+.45*Math.tanh(scaleHeights-1));
    return travel*speed*.25+shear*speed*Math.sin(flow.waveNumber*Math.asin(y));
  };
}

// Compose the vortex inverse with the zonal inverse at the departure
// latitude. Each transform preserves area on the sphere independently.
export function parcelRow(storms:Vortex[],y:number,r:number){
  const candidates=storms.filter(s=>(y-s.y)**2<2*s.extent);
  return (x:number,z:number)=>{
    for(const s of candidates){
      if(1-r*(x*s.x+z*s.z)-y*s.y>=s.extent)continue;
      const [a,b,c]=parcelOrigin(x*r,y,z*r,storms);
      const latitude=Math.max(-1,Math.min(1,b));
      return {u:Math.atan2(c,a)/(2*Math.PI),v:.5+Math.asin(latitude)/Math.PI,y:latitude};
    }
  };
}

// Each level carries grey scattering and a spectrally selective absorber.
// Both use the same departure point. Renormalize the two spherical integrals
// separately after interpolation to avoid changing the pigment inventory.
export function moveCloudStrata(source:CloudStrata,w:number,h:number,storms:Vortex[],drift:ReturnType<typeof layerDrift>){
  const {radii,scaleHeight}=source,n=w*h;
  const scatter=new Float32Array(source.scatter.length);
  const trace=source.trace&&new Float32Array(source.trace.length);
  const columns=new Float64Array(n);
  const origins=Array.from({length:h},(_,j)=>{
    const v=j/(h-1),r=j===0||j===h-1?0:Math.sin(Math.PI*v);
    const row=parcelRow(storms,Math.sin(Math.PI*(v-.5)),r);
    return Array.from({length:w},(_,i)=>row(Math.cos(2*Math.PI*i/w),Math.sin(2*Math.PI*i/w)));
  });
  for(let k=0;k<radii.length;k++){
    const start=k*n;
    const weight=.5*(radii[Math.min(k+1,radii.length-1)]-radii[Math.max(0,k-1)])*(1+radii[k])**2;
    let mass=0,moved=0,pigment=0,carried=0;
    for(let j=0;j<h;j++){
      const v=j/(h-1),r=j===0||j===h-1?0:Math.sin(Math.PI*v),y=Math.sin(Math.PI*(v-.5));
      const offset=drift(y,radii[k]/scaleHeight);
      for(let i=0;i<w;i++){
        const p=start+j*w+i,origin=origins[j][i];
        const u=origin?origin.u-drift(origin.y,radii[k]/scaleHeight):i/w-offset;
        const t=origin?origin.v*(h-1):j;
        const col=(u-Math.floor(u))*w;
        const left=Math.floor(col)%w,right=(left+1)%w,row=Math.floor(t);
        const a=start+row*w,b=start+Math.min(row+1,h-1)*w;
        const f=col-Math.floor(col),g=t-row;
        const sample=(data:Float32Array)=>(1-g)*((1-f)*data[a+left]+f*data[a+right])
          +g*((1-f)*data[b+left]+f*data[b+right]);
        scatter[p]=sample(source.scatter);
        mass+=r*source.scatter[p];moved+=r*scatter[p];
        if(trace&&source.trace){
          trace[p]=sample(source.trace);
          pigment+=r*source.trace[p];carried+=r*trace[p];
        }
      }
    }
    for(let i=0;i<n;i++){
      const p=start+i;
      scatter[p]=moved>0?scatter[p]*mass/moved:source.scatter[p];
      if(trace&&source.trace)trace[p]=carried>0?trace[p]*pigment/carried:source.trace[p];
      columns[i]+=weight*scatter[p];
    }
  }
  return {scatter,trace,columns};
}
