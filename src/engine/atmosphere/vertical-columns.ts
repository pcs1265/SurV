import type { OpticalVolumeAtlas } from './optical-atlas';

// Cumulative vertical molecular extinction (RGB) and conservative particle
// optical depth (A). Same quadrature and angular basis as the volume atlas.
// Fine cloud density is applied at the point of use, not baked twice.
export function buildVerticalOpticalColumns(a:OpticalVolumeAtlas,data:Float32Array=new Float32Array(a.extinction.length)){
  const stride=a.width*a.height*4;
  for(let k=a.depth-2;k>=0;k--){
    const dz=a.radii[k+1]-a.radii[k];
    for(let i=k*stride;i<(k+1)*stride;i+=4){
      const j=i+stride;
      for(let c=0;c<3;c++){
        const p=Math.max(0,a.scattering[i+c]-a.rayleighScattering[i+c]);
        const q=Math.max(0,a.scattering[j+c]-a.rayleighScattering[j+c]);
        data[i+c]=data[j+c]+.5*dz*(Math.max(0,a.extinction[i+c]-p)+Math.max(0,a.extinction[j+c]-q));
      }
      data[i+3]=data[j+3]+.5*dz*(Math.max(0,a.scattering[i+1]-a.rayleighScattering[i+1])+Math.max(0,a.scattering[j+1]-a.rayleighScattering[j+1]));
    }
  }
  return data;
}

// Conservative isotropic two-stream slab, black lower boundary.
// Optical depth measured downward, normalized incident beam irradiance = 1.
// D and U are diffuse fluxes; direct vertical flux = mu*exp(-t/mu).
// This analytic form avoids unstable growing exponentials at large depth.
export function conservativeSlab(total:number,depth:number,mu:number){
  if(![total,depth,mu].every(Number.isFinite)||total<0||depth<0||depth>total||mu<=0||mu>1)
    throw new RangeError('Invalid two-stream slab');
  const m=1/Math.sqrt(3),a=.5/m;
  const loss=-Math.expm1(-total/mu),local=-Math.expm1(-depth/mu);
  const q=mu*(1-(.5-a*mu)*loss)/(1+a*total);
  const down=Math.max(0,-a*q*depth+(a*mu*mu+.5*mu)*local);
  const net=q-mu*Math.exp(-depth/mu);
  const up=Math.max(0,down-net);
  return {down,up,direct:mu*Math.exp(-depth/mu),mean:(down+up)/(4*Math.PI*m)};
}

export function meanCloudHeight(a:OpticalVolumeAtlas){
  let weight=0,moment=0;
  const stride=a.width*a.height*4;
  for(let k=1;k<a.depth;k++){
    const h=(a.radii[k-1]+a.radii[k])*.5,dr=a.radii[k]-a.radii[k-1];
    for(let y=1;y<a.height-1;y++){
      const area=Math.sin(Math.PI*y/(a.height-1));
      for(let x=0;x<a.width;x++){
        const i=k*stride+(y*a.width+x)*4+1,j=i-stride;
        const p=Math.max(0,a.scattering[i]-a.rayleighScattering[i]);
        const q=Math.max(0,a.scattering[j]-a.rayleighScattering[j]);
        const w=.5*(p+q)*dr*area*(1+h)**2;
        weight+=w;moment+=w*h;
      }
    }
  }
  return weight>0?moment/weight:0;
}
