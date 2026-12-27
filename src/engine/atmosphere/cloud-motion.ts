import { halfUnit } from '../../half-unit';
import { layerDrift,moveCloudStrata,parcelRow,type CloudStrata,type LayerFrame } from './cloud-strata';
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
  movingBoundary?:boolean;
}

export interface BoundaryFlow {width:number;height:number;data:Uint16Array}
export interface CloudFrame extends CloudDensityDetail { layers?:LayerFrame; boundary?:BoundaryFlow; }

// A unit direction remains continuous across the antimeridian and poles.
// RGBA16F supports linear filtering in WebGL2 without extensions.
function signedHalf(value:number){
  return value<0?32768+halfUnit(-value):halfUnit(value);
}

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
    const layers=source.strata&&moveCloudStrata(source.strata,w,h,field,drift,seconds);
    const data=new Float32Array(base.data.length);
    const step=width%2===0&&height%2===1?2:1;
    const boundary=source.movingBoundary?{
      width:width/step,height:(height-1)/step+1,
      data:new Uint16Array(4*(width/step)*((height-1)/step+1)),
    }:undefined;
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
        if(boundary&&j%step===0&&i%step===0){
          const latitude=origin?.y??y;
          const radius=origin?Math.sqrt(Math.max(0,1-latitude*latitude)):r;
          const lon=2*Math.PI*((origin?.u??i/width)-drift(latitude,0));
          const p=4*((j/step)*boundary.width+i/step);
          boundary.data[p]=signedHalf(radius*Math.cos(lon));
          boundary.data[p+1]=signedHalf(latitude);
          boundary.data[p+2]=signedHalf(radius*Math.sin(lon));
        }
        after+=weight(layers?.columns??columns)*data[index];
      }
    }
    // Correct the quadrature residual in integrated particle cross section.
    if(after>0&&before!==after){
      const scale=before/after;
      for(let i=0;i<data.length;i++)data[i]*=scale;
    }
    return {width,height,data,layers,boundary};
  };
}
