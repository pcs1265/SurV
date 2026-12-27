import { overturn } from './overturning';
import { airFields,parcelOptics,type ParcelAir } from './parcel-air';
import { parcelOrigin,type Vortex } from '../../atmospheric-vortices';
import { zonalFlow } from '../../zonal-flow';
import type { PhysicalSurface } from '../../planet-formation';
import type { OpticalVolumeAtlas } from './optical-atlas';
import { traceSpectrum,retentionField,retainedPigment } from './trace-absorber';
import { buildVerticalOpticalColumns,meanCloudHeight } from './vertical-columns';

export interface CloudStrata {
  scatter:Float32Array;
  trace?:Float32Array;
  radii:Float32Array;
  scaleHeight:number;
  air?:ParcelAir;
}

export function separateCloudStrata(a:OpticalVolumeAtlas,scaleHeight:number,trace?:Float32Array,air?:ParcelAir):CloudStrata{
  const scatter=new Float32Array(a.width*a.height*a.depth);
  const gas=air?undefined:new Float32Array(scatter.length*3);
  a.gasExtinction=gas;
  for(let i=0;i<scatter.length;i++){
    // All current condensates have grey Q=2 and the same HG moment.
    scatter[i]=Math.max(0,a.scattering[4*i+1]-a.rayleighScattering[4*i+1]);
    if(gas)for(let c=0;c<3;c++)gas[i*3+c]=Math.max(0,a.extinction[i*4+c]-scatter[i]-(trace?.[i]??0)*traceSpectrum[c]);
  }
  return {scatter,trace,radii:a.radii,scaleHeight,air};
}

export interface LayerFrame {
  scatter:Float32Array;
  trace?:Float32Array;
  molecular?:ReturnType<typeof parcelOptics>;
}

export function applyCloudStrata(a:OpticalVolumeAtlas,frame:LayerFrame){
  const gas=frame.molecular?.extinction??a.gasExtinction;
  if(!gas)throw new Error('Missing molecular extinction');
  const {scatter,trace}=frame;
  for(let i=0;i<scatter.length;i++){
    const cloud=scatter[i],tag=trace?.[i]??0;
    for(let c=0;c<3;c++){
      const j=i*4+c;
      if(frame.molecular)a.rayleighScattering[j]=frame.molecular.scattering[i*3+c];
      a.scattering[j]=a.rayleighScattering[j]+cloud;
      a.extinction[j]=Math.max(a.scattering[j],gas[i*3+c]+cloud+tag*traceSpectrum[c]);
      a.particleMoment[j]=.75*cloud;
    }
  }
  a.verticalColumns=buildVerticalOpticalColumns(a,a.verticalColumns);
  a.meanCloudHeight=meanCloudHeight(a);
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
      const [a,b,c]=parcelOrigin(x*r,y,z*r,storms,true);
      const latitude=Math.max(-1,Math.min(1,b));
      return {u:Math.atan2(c,a)/(2*Math.PI),v:.5+Math.asin(latitude)/Math.PI,y:latitude};
    }
  };
}

// Each level carries grey scattering and a spectrally selective absorber.
// Both use the same departure point. Renormalize the two spherical integrals
// separately after interpolation to avoid changing the pigment inventory.
export function moveCloudStrata(source:CloudStrata,w:number,h:number,storms:Vortex[],drift:ReturnType<typeof layerDrift>,seconds=0){
  const {radii,scaleHeight}=source,n=w*h;
  const inputs=source.air?airFields(source.air):[];
  const cloudIndex=inputs.length;
  inputs.push(source.scatter);
  if(source.trace)inputs.push(source.trace);
  const replacement=source.air?.replacement;
  const dilution=replacement&&source.trace?new Float32Array(source.scatter.length):undefined;
  const fields=transportShells(inputs,w,h,radii,scaleHeight,storms,drift,replacement,dilution);
  const scatter=fields[cloudIndex],trace=fields[cloudIndex+1];
  if(source.air){
    // Carry the dilution tag with its host, then recover the local ratio.
    if(trace&&dilution){
      for(let i=0;i<trace.length;i++)dilution[i]*=trace[i];
      fields.push(dilution);
    }
    overturn(source.air,fields,w,h,radii,Math.max(0,seconds));
    if(trace&&dilution)for(let i=0;i<trace.length;i++)dilution[i]=trace[i]>0?dilution[i]/trace[i]:0;
  }
  const columns=new Float64Array(n);
  for(let k=0;k<radii.length;k++){
    const weight=.5*(radii[Math.min(k+1,radii.length-1)]-radii[Math.max(0,k-1)])*(1+radii[k])**2;
    for(let i=0;i<n;i++)columns[i]+=weight*scatter[k*n+i];
  }
  if(trace&&dilution){
    const angles=retentionField(w,h,storms);
    for(let i=0;i<trace.length;i++)trace[i]*=retainedPigment(dilution[i],angles[i%n]);
  }
  const molecular=source.air&&parcelOptics(source.air,fields,w,h,seconds,trace);
  return {scatter,trace,columns,molecular};
}

// All fields follow one backtrace. Interpolation error is corrected for
// each independent inventory using its spherical area integral.
export function transportShells(inputs:Float32Array[],w:number,h:number,radii:Float32Array,
  scaleHeight:number,storms:Vortex[],drift:ReturnType<typeof layerDrift>,replacement?:Float32Array,dilution?:Float32Array){
  const n=w*h;
  const fields=inputs.map(field=>new Float32Array(field.length));
  const original=new Float64Array(fields.length),moved=new Float64Array(fields.length);
  const origins=Array.from({length:h},(_,j)=>{
    const v=j/(h-1),r=j===0||j===h-1?0:Math.sin(Math.PI*v);
    const row=parcelRow(storms,Math.sin(Math.PI*(v-.5)),r);
    return Array.from({length:w},(_,i)=>row(Math.cos(2*Math.PI*i/w),Math.sin(2*Math.PI*i/w)));
  });
  for(let k=0;k<radii.length;k++){
    const start=k*n;
    original.fill(0);moved.fill(0);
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
        const sample=(data:Float32Array,base=0)=>(1-g)*((1-f)*data[a+left-base]+f*data[a+right-base])
          +g*((1-f)*data[b+left-base]+f*data[b+right-base]);
        if(replacement&&dilution)dilution[p]=sample(replacement,start);
        for(let q=0;q<fields.length;q++){
          fields[q][p]=sample(inputs[q]);
          original[q]+=r*inputs[q][p];
          moved[q]+=r*fields[q][p];
        }
      }
    }
    for(let q=0;q<fields.length;q++){
      const field=fields[q];
      const scale=moved[q]>0?original[q]/moved[q]:0;
      for(let p=start;p<start+n;p++)field[p]=scale>0?field[p]*scale:inputs[q][p];
    }
  }
  return fields;
}
