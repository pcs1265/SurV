import type { OpticalVolumeAtlas } from './optical-atlas';

export interface CloudDensityDetail {width:number;height:number;data:Float32Array;}
// A factorized subgrid density reconstruction. Redistribute the integrated
// particle scattering cross section in angle, not the displayed opacity.
// The radial physics atlas supplies the envelope and vertical structure.
export function buildCloudDensityDetail(a:OpticalVolumeAtlas,width:number,height:number,anomaly:Float32Array):CloudDensityDetail{
  if(!Number.isInteger(width)||width<4||!Number.isInteger(height)||height<3||anomaly.length!==width*height||anomaly.some(x=>!Number.isFinite(x)))
    throw new RangeError('Invalid cloud density detail');
  const column=new Float64Array(a.width*a.height);
  for(let k=1;k<a.depth;k++){
    const dr=a.radii[k]-a.radii[k-1],r0=(1+a.radii[k-1])**2,r1=(1+a.radii[k])**2;
    for(let j=0;j<column.length;j++){
      const i=(k*column.length+j)*4+1,b=i-column.length*4;
      column[j]+=.5*dr*(r0*Math.max(0,a.scattering[b]-a.rayleighScattering[b])+r1*Math.max(0,a.scattering[i]-a.rayleighScattering[i]));
    }
  }
  const sample=(data:Float64Array,x:number,y:number)=>{
    const u=x/width*a.width,v=y/(height-1)*(a.height-1);
    const i=Math.floor(u)%a.width,j=Math.floor(v),i1=(i+1)%a.width,j1=Math.min(j+1,a.height-1);
    const f=u-Math.floor(u),g=v-j;
    return (1-g)*((1-f)*data[j*a.width+i]+f*data[j*a.width+i1])+g*((1-f)*data[j1*a.width+i]+f*data[j1*a.width+i1]);
  };
  const data=new Float32Array(anomaly.length),weights=new Float64Array(data.length);
  const mass=new Float64Array(column.length),weighted=new Float64Array(column.length);
  const bin=(x:number,y:number)=>Math.round(y/(height-1)*(a.height-1))*a.width+Math.round(x/width*a.width)%a.width;
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const i=y*width+x,b=bin(x,y),w=Math.sin(Math.PI*y/(height-1))*sample(column,x,y);
    const f=Math.exp(anomaly[i]);
    if(!Number.isFinite(f)||f<=0)throw new RangeError('Cloud density detail outside numerical range');
    data[i]=f;weights[i]=w;mass[b]+=w;weighted[b]+=w*f;
  }
  const scale=Float64Array.from(mass,(m,i)=>weighted[i]>0?m/weighted[i]:1);
  let before=0,after=0;
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const i=y*width+x;data[i]*=sample(scale,x,y);
    before+=weights[i];after+=weights[i]*data[i];
  }
  // Correct the small global residual introduced by interpolating the local
  // normalizers. Conserves the integrated particle cross section at the
  // fine quadrature; does not claim per-altitude conservative remapping.
  if(before>0&&after>0)for(let i=0;i<data.length;i++)data[i]*=before/after;
  else data.fill(1);
  return {width,height,data};
}

export function sampleCloudDensityFactor(detail:CloudDensityDetail,u:number,v:number){
  const x=((u%1+1)%1)*detail.width,y=Math.max(0,Math.min(1,v))*(detail.height-1);
  const i=Math.floor(x)%detail.width,j=Math.floor(y),i1=(i+1)%detail.width,j1=Math.min(j+1,detail.height-1),f=x-Math.floor(x),g=y-j;
  const a=detail.data[j*detail.width+i],b=detail.data[j*detail.width+i1],c=detail.data[j1*detail.width+i],d=detail.data[j1*detail.width+i1];
  return (1-g)*((1-f)*a+f*b)+g*((1-f)*c+f*d);
}
