import { createVortexField, parcelOrigin } from '../../atmospheric-vortices';
import type { PhysicalSurface } from '../../planet-formation';
import { sampleCloudDensityFactor, type CloudDensityDetail } from './cloud-density-detail';

export interface CloudMotion {
  base:CloudDensityDetail;
  columns:Float64Array;
  width:number;
  height:number;
  resolution:number;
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
  return (seconds:number):CloudDensityDetail=>{
    const field=storms(seconds);
    const data=base.data.slice();
    let before=0,after=0;
    for(let j=0;j<height;j++){
      const v=j/(height-1),y=Math.sin(Math.PI*(v-.5)),r=j===0||j===height-1?0:Math.sin(Math.PI*v);
      const local=field.filter(s=>(y-s.y)**2<2*s.extent);
      const row=v*(h-1),a=Math.floor(row),b=Math.min(a+1,h-1),g=row-a;
      for(let i=0;i<width;i++){
        const index=j*width+i,x=r*cos[i],z=r*sin[i];
        const col=i*w/width,l=Math.floor(col),right=(l+1)%w,f=col-l;
        const weight=r*((1-g)*((1-f)*columns[a*w+l]+f*columns[a*w+right])
          +g*((1-f)*columns[b*w+l]+f*columns[b*w+right]));
        before+=weight*data[index];
        for(const s of local){
          if(1-x*s.x-y*s.y-z*s.z>=s.extent)continue;
          const [px,py,pz]=parcelOrigin(x,y,z,field);
          data[index]=sampleCloudDensityFactor(base,Math.atan2(pz,px)/(2*Math.PI),
            .5+Math.asin(Math.min(1,Math.max(-1,py)))/Math.PI);
          break;
        }
        after+=weight*data[index];
      }
    }
    // Correct the quadrature residual in integrated particle cross section.
    if(after>0&&before!==after){
      const scale=before/after;
      for(let i=0;i<data.length;i++)data[i]*=scale;
    }
    return {width,height,data};
  };
}
