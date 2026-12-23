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
}
export function buildOpticalVolumeAtlas(volume:AtmosphereVolume,gas:GasOpticalProperties,
  width=96,height=49):OpticalVolumeAtlas {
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
        const m=sampleMedium(volume,gas,[dir[0]*sampleR,dir[1]*sampleR,dir[2]*sampleR]);
        const i=((k*height+y)*width+x)*4;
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
// Independent CPU emulation of the GPU trilinear texture reconstruction.
// Input position uses metres; output uses inverse metres like sampleMedium.
export function sampleOpticalAtlas(a:OpticalVolumeAtlas,p:Vec3):MediumSample{
  const r=Math.hypot(...p),h=(r-a.radiusM)/a.radiusM;
  const extinction:[number,number,number]=[0,0,0],scattering:[number,number,number]=[0,0,0];
  const rayleighScattering:[number,number,number]=[0,0,0],particleMoment:[number,number,number]=[0,0,0];
  if(!Number.isFinite(h)||h<0||h>a.radii[a.depth-1]) return {extinction,scattering,emission:[0,0,0]};
  const lon=(Math.atan2(p[2],p[0])/(2*Math.PI)+1)%1*a.width;
  const lat=(Math.asin(Math.max(-1,Math.min(1,p[1]/r)))/Math.PI+.5)*(a.height-1);
  const x0=Math.floor(lon),x1=(x0+1)%a.width,y0=Math.floor(lat),y1=Math.min(y0+1,a.height-1);
  const u=lon-x0,v=lat-y0;
  let lo=0,hi=a.depth-1;
  while(hi-lo>1){const mid=(lo+hi)>>1;if(a.radii[mid]<=h)lo=mid;else hi=mid;}
  const w=(h-a.radii[lo])/(a.radii[hi]-a.radii[lo]);
  const mix=(x:number,y:number,t:number)=>x+(y-x)*t;
  function sample(data:Float32Array,c:number,k:number){
    const at=(x:number,y:number)=>data[((k*a.height+y)*a.width+x)*4+c];
    return mix(mix(at(x0,y0),at(x1,y0),u),mix(at(x0,y1),at(x1,y1),u),v);
  }
  for(let c=0;c<3;c++){
    extinction[c]=mix(sample(a.extinction,c,lo),sample(a.extinction,c,hi),w)/a.radiusM;
    scattering[c]=mix(sample(a.scattering,c,lo),sample(a.scattering,c,hi),w)/a.radiusM;
    rayleighScattering[c]=mix(sample(a.rayleighScattering,c,lo),sample(a.rayleighScattering,c,hi),w)/a.radiusM;
    particleMoment[c]=mix(sample(a.particleMoment,c,lo),sample(a.particleMoment,c,hi),w)/a.radiusM;
  }
  return {extinction,scattering,rayleighScattering,particleMoment,emission:[0,0,0]};
}
