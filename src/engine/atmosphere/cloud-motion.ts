import { layerDrift,moveCloudStrata,parcelRow,type CloudStrata } from './cloud-strata';
import { createVortexField } from '../../atmospheric-vortices';
import type { PhysicalSurface } from '../../planet-formation';
import { sampleCloudDensityFactor, type CloudDensityDetail } from './cloud-density-detail';

export interface CloudMotion {
  base:CloudDensityDetail;
  columns:Float64Array;
  width:number;
  height:number;
  resolution:number;
  strata?:CloudStrata;
  cloudHeight?:number;
}

export interface CloudFrame extends CloudDensityDetail { layers?:Pick<CloudStrata,'scatter'|'trace'>; }

// Reconstruct from the original parcel field at absolute simulation time.
// Repeated sampling of the previous frame would diffuse the filaments and
// make the result depend on playback speed and camera visibility.
export function createCloudMotion(source:CloudMotion,model:PhysicalSurface,seed:number){
  const {base,columns,width:w,height:h,resolution}=source;
  const {width,height}=base;
  const storms=createVortexField(model,seed,resolution);
  const cos=Float64Array.from({length:width},(_,i)=>Math.cos(2*Math.PI*i/width));
  const sin=Float64Array.from({length:width},(_,i)=>Math.sin(2*Math.PI*i/width));
  return (seconds:number):CloudFrame=>{
    const field=storms(seconds);
    const drift=layerDrift(model,seconds);
    const layers=source.strata&&moveCloudStrata(source.strata,w,h,field,drift);
    const data=new Float32Array(base.data.length);
    let before=0,after=0;
    for(let j=0;j<height;j++){
      const v=j/(height-1),y=Math.sin(Math.PI*(v-.5)),r=j===0||j===height-1?0:Math.sin(Math.PI*v);
      const offset=drift(y,source.cloudHeight??1);
      const originAt=parcelRow(field,y,r);
      const row=v*(h-1),a=Math.floor(row),b=Math.min(a+1,h-1),g=row-a;
      for(let i=0;i<width;i++){
        const index=j*width+i;
        const col=i*w/width,l=Math.floor(col),right=(l+1)%w,f=col-l;
        const weight=(columns:Float64Array)=>r*((1-g)*((1-f)*columns[a*w+l]+f*columns[a*w+right])
          +g*((1-f)*columns[b*w+l]+f*columns[b*w+right]));
        before+=weight(columns)*base.data[index];
        const origin=originAt(cos[i],sin[i]);
        const u=origin?origin.u-drift(origin.y,source.cloudHeight??1):i/width-offset;
        data[index]=sampleCloudDensityFactor(base,u,origin?.v??v);
        after+=weight(layers?.columns??columns)*data[index];
      }
    }
    // Correct the quadrature residual in integrated particle cross section.
    if(after>0&&before!==after){
      const scale=before/after;
      for(let i=0;i<data.length;i++)data[i]*=scale;
    }
    return {width,height,data,layers};
  };
}
