import type { AirSampler } from './parcel-air';
import type { CloudMotion,BoundaryFlow } from './cloud-motion';
import { sampleCloudDensityFactor,type CloudDensityDetail } from './cloud-density-detail';
import type { Vec3 } from '../../space-scene';
import { sampleMedium, type AtmosphereVolume, type GasOpticalProperties, type MediumSample } from './volume';

// Radial samples include both finite boundaries and every cell center.
// Angular texture rows run from y=-1 to y=+1. Longitude is periodic.
// Coefficients are stored per reference radius for stable GPU integration.
export interface OpticalVolumeAtlas {
  width:number;
  height:number;
  depth:number;
  radiusM:number;
  radii:Float32Array;
  extinction:Float32Array;
  scattering:Float32Array;
  rayleighScattering:Float32Array;
  particleMoment:Float32Array;
  // Optional factorized, mass-normalized fine angular condensate density.
  motion?:CloudMotion;
  boundary?:BoundaryFlow;
  gasExtinction?:Float32Array;
  cloudDetail?:CloudDensityDetail;
  verticalColumns?:Float32Array;
  meanCloudHeight?:number;
}
export function buildOpticalVolumeAtlas(volume:AtmosphereVolume,gas:GasOpticalProperties,
  width=96,height=49,trace?:Float32Array,sampler?:AirSampler):OpticalVolumeAtlas {
  if(!Number.isInteger(width)||width<4||width>512||!Number.isInteger(height)||height<3||height>257)
    throw new RangeError('Invalid optical atlas dimensions');
  const {profile:p}=volume,radiusM=p.input.radiusM,depth=2*p.input.levels+1;
  if(width*height*depth>8000000) throw new RangeError('Optical atlas memory budget exceeded');
  const radii=new Float32Array(depth);
  const extinction=new Float32Array(width*height*depth*4),scattering=new Float32Array(extinction.length);
  const rayleighScattering=new Float32Array(extinction.length),particleMoment=new Float32Array(extinction.length);
  // Store altitude/radius, not absolute normalized radii, to retain precision
  // for thin atmospheres. Sample physical radii before Float32 conversion.
  for(let k=0;k<depth;k++){
    const r=k%2?p.centerRadiusM[(k-1)/2]:p.boundaryRadiusM[k/2];
    radii[k]=(r-radiusM)/radiusM;
    if(k&&radii[k]<=radii[k-1]) throw new RangeError('Radial atlas precision exhausted');
    for(let y=0;y<height;y++){
      const latitude=(y/(height-1)-.5)*Math.PI;
      const cy=y===0||y===height-1?0:Math.cos(latitude),sy=Math.sin(latitude);
      for(let x=0;x<width;x++){
        const lon=x/width*2*Math.PI;
        const dir:Vec3=[cy*Math.cos(lon),sy,cy*Math.sin(lon)];
        // Rounding a point exactly on a finite spherical boundary can move
        // it outside the volume. Evaluate just inside by a few ulps.
        const sampleR=k===0?r+radiusM*4*Number.EPSILON:k===depth-1?r-radiusM*4*Number.EPSILON:r;
        const m=sampleMedium(volume,gas,[dir[0]*sampleR,dir[1]*sampleR,dir[2]*sampleR],sampler,(k*height+y)*width+x);
        const i=((k*height+y)*width+x)*4;
        if(trace)trace[i/4]=(m.traceExtinction??0)*radiusM;
        for(let c=0;c<3;c++){
          extinction[i+c]=m.extinction[c]*radiusM;
          scattering[i+c]=m.scattering[c]*radiusM;
          rayleighScattering[i+c]=(m.rayleighScattering?.[c]??0)*radiusM;
          particleMoment[i+c]=(m.particleMoment?.[c]??0)*radiusM;
          if(!Number.isFinite(extinction[i+c])||!Number.isFinite(scattering[i+c]))
            throw new RangeError('Optical coefficient exceeds GPU precision');
        }
      }
    }
  }
  return {width,height,depth,radiusM,radii,extinction,scattering,rayleighScattering,particleMoment};
}
export interface RadialAtlasGrid {
  width:number; height:number; depth:number; radiusM:number; radii:Float32Array;
}
export interface AtlasAddress { x0:number; x1:number; y0:number; y1:number; lo:number; hi:number; u:number; v:number; w:number; }
// Body-fixed normalized position. A small tolerance covers roundoff at
// radial boundaries, but not positions physically outside the domain.
export function opticalAtlasAddress(a:RadialAtlasGrid,p:Vec3):AtlasAddress|undefined{
  const r=Math.hypot(...p),raw=r-1,top=a.radii[a.depth-1];
  if(!Number.isFinite(raw)||raw < -1e-12||raw > top+1e-12)return;
  const h=Math.max(0,Math.min(top,raw));
  const lon=(Math.atan2(p[2],p[0])/(2*Math.PI)+1)%1*a.width;
  const lat=(Math.asin(Math.max(-1,Math.min(1,p[1]/r)))/Math.PI+.5)*(a.height-1);
  const x0=Math.floor(lon),x1=(x0+1)%a.width,y0=Math.floor(lat),y1=Math.min(y0+1,a.height-1);
  let lo=0,hi=a.depth-1;
  while(hi-lo>1){const mid=(lo+hi)>>1;if(a.radii[mid]<=h)lo=mid;else hi=mid;}
  return {x0,x1,y0,y1,lo,hi,u:lon-x0,v:lat-y0,w:(h-a.radii[lo])/(a.radii[hi]-a.radii[lo])};
}
export function sampleAtlasChannel(a:RadialAtlasGrid,data:Float32Array,b:AtlasAddress,c:number){
  const mix=(x:number,y:number,t:number)=>x+(y-x)*t;
  const layer=(k:number)=>{
    const i=(k*a.height+b.y0)*a.width*4+c,j=(k*a.height+b.y1)*a.width*4+c;
    return mix(mix(data[i+b.x0*4],data[i+b.x1*4],b.u),mix(data[j+b.x0*4],data[j+b.x1*4],b.u),b.v);
  };
  return mix(layer(b.lo),layer(b.hi),b.w);
}
// Independent CPU emulation of GPU texture reconstruction. Coefficients
// returned by this normalized variant are per reference radius.
export function sampleNormalizedOpticalAtlas(a:OpticalVolumeAtlas,p:Vec3):MediumSample{
  const extinction:[number,number,number]=[0,0,0],scattering:[number,number,number]=[0,0,0];
  const rayleighScattering:[number,number,number]=[0,0,0],particleMoment:[number,number,number]=[0,0,0];
  const b=opticalAtlasAddress(a,p);
  if(b)for(let c=0;c<3;c++){
    extinction[c]=sampleAtlasChannel(a,a.extinction,b,c);
    scattering[c]=sampleAtlasChannel(a,a.scattering,b,c);
    rayleighScattering[c]=sampleAtlasChannel(a,a.rayleighScattering,b,c);
    particleMoment[c]=sampleAtlasChannel(a,a.particleMoment,b,c);
  }
  if(b&&a.cloudDetail){
    const factor=sampleCloudDensityFactor(a.cloudDetail,(b.x0+b.u)/a.width,(b.y0+b.v)/(a.height-1));
    for(let c=0;c<3;c++){
      const particles=Math.max(0,scattering[c]-rayleighScattering[c]);
      extinction[c]=Math.max(0,extinction[c]+(factor-1)*particles);
      scattering[c]=rayleighScattering[c]+factor*particles;
      particleMoment[c]*=factor;
    }
  }
  return {extinction,scattering,rayleighScattering,particleMoment,emission:[0,0,0]};
}
export function sampleOpticalAtlas(a:OpticalVolumeAtlas,p:Vec3):MediumSample{
  const m=sampleNormalizedOpticalAtlas(a,[p[0]/a.radiusM,p[1]/a.radiusM,p[2]/a.radiusM]);
  const scale=(v:Vec3):Vec3=>[v[0]/a.radiusM,v[1]/a.radiusM,v[2]/a.radiusM];
  return {extinction:scale(m.extinction),scattering:scale(m.scattering),
    rayleighScattering:scale(m.rayleighScattering!),particleMoment:scale(m.particleMoment!),emission:[0,0,0]};
}
