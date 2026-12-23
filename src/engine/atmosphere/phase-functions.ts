import type { Vec3 } from '../../space-scene';
import type { MediumSample } from './volume';
const clamp=(x:number,lo:number,hi:number)=>Math.max(lo,Math.min(hi,x));
export function rayleighPhase(cosine:number){
  const mu=clamp(cosine,-1,1);
  return 3*(1+mu*mu)/(16*Math.PI);
}
export function henyeyGreensteinPhase(cosine:number,asymmetry:number){
  const mu=clamp(cosine,-1,1),g=clamp(asymmetry,-.95,.95);
  return (1-g*g)/(4*Math.PI*Math.pow(1+g*g-2*g*mu,1.5));
}
// Cosine between incoming photon direction and outgoing photon direction.
// For a camera-to-sample ray and sample-to-star vector, mu = dot(view,star).
// A mixture of particle populations is reduced to its first scattering
// moment per RGB channel; this preserves total scattering and mean cosine,
// but is not an exact mixture of distinct HG lobes.
export function phaseWeightedScattering(m:MediumSample,cosine:number):Vec3{
  const rayleigh=rayleighPhase(cosine);
  const result:[number,number,number]=[0,0,0];
  for(let c=0;c<3;c++){
    const molecular=clamp(m.rayleighScattering?.[c]??0,0,m.scattering[c]);
    const particles=m.scattering[c]-molecular;
    const g=particles>0?(m.particleMoment?.[c]??0)/particles:0;
    result[c]=molecular*rayleigh+particles*henyeyGreensteinPhase(cosine,g);
  }
  return result;
}
