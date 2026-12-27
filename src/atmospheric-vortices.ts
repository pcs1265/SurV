import { interactVortices } from './vortex-interaction';
import type { PhysicalSurface } from './planet-formation';
import type { CloudSphere } from './cloud-sphere';
import { hash, TAU } from './spherical-noise';
import { jetAt, zonalFlow } from './zonal-flow';

// Finite-core vortex particles on a unit sphere. Angular velocity and
// accumulated parcel rotation use the same compact radial profile.
export interface Vortex {
  slot: number; generation: number; birth: number; lifetime: number;
  x: number; y: number; z: number;
  east: readonly [number,number,number];
  south: readonly [number,number,number];
  aspect: number;
  extent: number; // 1 - cos(angular support)
  rate: number; // full core rotation before the grid split
  spin: number; // resolved radians per second
  rotation: number; // total rotation for a reconstruction without grid advection
  twist: number; // radians over the lifetime of visible filaments
}

export function createVortexField(model: PhysicalSurface, seed: number, cellsPerFace: number) {
  if (!(cellsPerFace>0 && Number.isInteger(cellsPerFace))) throw new RangeError('Invalid circulation resolution');
  const flow = zonalFlow(model);
  const { speed, omega } = model.climate;
  const radius = model.radiusKm * 1000;
  const k = flow.waveNumber;
  const turnover = radius / (speed * k);
  const coupling = 1 - .85 * model.body.transmission;
  const slots = Math.min(128, Math.ceil(4 * k));
  // Index each generation in absolute time. Particle evolution is independent
  // of the short overlapping replay windows used by the condensate solver.
  const tracks = Array.from({length:slots}, (_,i) => {
    const lifetime = turnover * (24 + 96 * hash(i,0,1,seed)) * coupling;
    return { lifetime, offset: hash(i,0,2,seed), generation: NaN, latitude: 0,
      longitude: 0, drift: 0, spin: 0, extent: 0, aspect: 1 };
  });
  return function at(seconds: number): Vortex[] {
    if (!Number.isFinite(seconds)) throw new RangeError('Invalid vortex time');
    const active: Vortex[] = [];
    for (let i=0;i<tracks.length;i++) {
      const track=tracks[i];
      const time=seconds/track.lifetime+track.offset, generation=Math.floor(time);
      if (generation!==track.generation) {
        track.generation=generation;
        const random=(n:number)=>hash(i,generation,n,seed+173);
        const longitude=TAU*random(1);
        const jet=(lat:number)=>jetAt(Math.cos(lat)*Math.cos(longitude), Math.sin(lat),
          Math.cos(lat)*Math.sin(longitude),seed,flow).shear;
        // Sample cross-stream velocity differences at the eddy scale.
        // Prefer high shear and suppress roll-up where the planetary
        // vorticity gradient dominates the velocity curvature scale.
        const halfWidth=Math.min(.21,(.52+1.08*random(2))/k);
        let latitude=0, shear=0;
        for (let j=0;j<4;j++) {
          const lat=Math.asin((2*random(3+j)-1)*.97);
          const gradient=(jet(lat+halfWidth)-jet(lat-halfWidth))/(2*halfWidth);
          if (Math.abs(gradient)>Math.abs(shear)) { latitude=lat; shear=gradient; }
        }
        const beta=2*omega*Math.cos(latitude)/radius;
        const excess=Math.max(0,Math.abs(shear)*speed/radius-beta*radius*halfWidth);
        track.latitude=latitude;
        track.longitude=longitude;
        track.drift=jet(latitude)*speed*coupling/(radius*Math.cos(latitude));
        track.spin=-Math.sign(shear)*excess*coupling;
        // Include the slower outer circulation that entrains nearby belts.
        const support=Math.min(.36,halfWidth*(1.25+2.8*random(7))*1.5);
        track.aspect=1+flow.coherence*(.25+1.35*random(8));
        track.extent=1-Math.cos(support);
      }
      if (!track.spin) continue;
      const age=time-generation;
      // Smooth shear growth, saturation, then dissipation. Finite tracer
      // memory bounds winding as particles mix with the surrounding air.
      const rise=Math.min(1,age*5), fall=Math.min(1,(1-age)*4);
      const envelope=rise*rise*(3-2*rise)*fall*fall*(3-2*fall);
      // Split rotation between resolved flux and subgrid reconstruction.
      // A core needs several cell widths across its short axis to carry
      // material without strong upwind diffusion.
      // Let the footprint grow and contract with the circulation. Keep
      // the resolved fraction fixed so the decay cannot amplify twist.
      const extent=track.extent*envelope;
      const cells=cellsPerFace*Math.sqrt(2*track.extent)/track.aspect;
      const resolved=cells*cells/(cells*cells+64);
      const rate=track.spin*envelope;
      const spin=rate*resolved;
      const memory=turnover*10;
      const duration=memory*(-Math.expm1(-age*track.lifetime/memory));
      const rotation=rate*duration,twist=(rate-spin)*duration;
      const lon=track.longitude+track.drift*age*track.lifetime;
      const r=Math.cos(track.latitude), y=Math.sin(track.latitude),c=Math.cos(lon),s=Math.sin(lon);
      active.push({slot:i,generation,birth:(generation-track.offset)*track.lifetime,lifetime:track.lifetime,
        x:r*c,y,z:r*s,east:[-s,0,c],south:[-y*c,r,-y*s],
        aspect:track.aspect,extent,rate,spin,rotation,twist});
    }
    // Limit the interaction horizon to the lifetime of a coherent eddy.
    interactVortices(active,2*turnover*coupling);
    return active;
  };
}

// Lambert equal-area coordinates keep an elliptical rotation area preserving
// on the sphere. The velocity is the derivative of the same parcel map.
function local(storm:Vortex,x:number,y:number,z:number) {
  const dot=x*storm.x+y*storm.y+z*storm.z;
  if (1-dot>=storm.extent) return;
  const scale=Math.sqrt(2/(1+dot));
  const {east:e,south:s,aspect}=storm;
  const a=(x*e[0]+y*e[1]+z*e[2])*scale;
  const b=(x*s[0]+y*s[1]+z*s[2])*scale;
  const q=(a*a+aspect*aspect*b*b)/(2*storm.extent);
  if (q>=1) return;
  return {a,b,weight:(1-q)**2/(1+1.5*q)};
}

// Opposing circulation cancels locally. The signed angle accumulated
// during tracer memory sets how much ambient air can enter a rotating core.
export function parcelRotation(x:number,y:number,z:number,vortices:readonly Vortex[]){
  let angle=0;
  for(const storm of vortices){
    const point=local(storm,x,y,z);
    if(point)angle+=storm.rotation*point.weight;
  }
  return angle;
}

export function addVortexWind(mesh: CloudSphere, vortices: readonly Vortex[], radius: number,
  east: Float64Array, south: Float64Array) {
  const bins=Array.from({length:32},(_,i)=>{
    const y=(i+.5)/16-1;
    return vortices.filter(v=>Math.abs(y-v.y)<=Math.sqrt(2*v.extent)+1/32);
  });
  for (let i=0;i<mesh.count;i++) {
    const [x,y,z]=mesh.points[i];
    let u=0,v=0,w=0;
    for (const storm of bins[Math.min(31,Math.floor(16*(y+1)))]) {
      const point=local(storm,x,y,z);
      if (!point) continue;
      const {a,b,weight}=point, {east:e,south:s,aspect}=storm;
      const rate=radius*storm.spin*weight;
      const da=-rate*b*aspect, db=rate*a/aspect;
      const dz=-(a*da+b*db);
      const scale=Math.sqrt(1-(a*a+b*b)/4);
      const du=scale*da+a*dz/(4*scale),dv=scale*db+b*dz/(4*scale);
      u+=du*e[0]+dv*s[0]+dz*storm.x;
      v+=du*e[1]+dv*s[1]+dz*storm.y;
      w+=du*e[2]+dv*s[2]+dz*storm.z;
    }
    const e=mesh.east[i],s=mesh.south[i];
    east[i]+=u*e[0]+v*e[1]+w*e[2];
    south[i]+=u*s[0]+v*s[1]+w*s[2];
  }
}

// The finite-volume column solver already advects the resolved part.
// Absolute-time volume replay starts from the original fields and needs both.
export function parcelOrigin(x:number,y:number,z:number,vortices:readonly Vortex[],fullRotation=false) {
  for (const storm of vortices) {
    const point=local(storm,x,y,z);
    if (!point) continue;
    const {a,b,weight}=point, {east:e,south:n,aspect}=storm;
    const angle=-(fullRotation?storm.rotation:storm.twist)*weight;
    const s=Math.sin(angle),c=Math.cos(angle);
    const u=c*a-s*b*aspect, v=c*b+s*a/aspect;
    const d=1-(u*u+v*v)/2,scale=Math.sqrt((1+d)/2);
    x=scale*(u*e[0]+v*n[0])+d*storm.x;
    y=scale*(u*e[1]+v*n[1])+d*storm.y;
    z=scale*(u*e[2]+v*n[2])+d*storm.z;
  }
  return [x,y,z] as const;
}

// Pack signed displacements in planet coordinates. Interpolation across the
// longitude seam or a pole never interpolates two wrapped angles.
export const displacementScale = .5;
export function writeParcelMap(data: Uint8Array, offset: number, width: number, height: number,
  vortices: readonly Vortex[]) {
  const cos = new Float64Array(width), sin = new Float64Array(width);
  for (let col=0;col<width;col++) {
    cos[col]=Math.cos(TAU*col/width);
    sin[col]=Math.sin(TAU*col/width);
  }
  const encode=(d:number)=>Math.min(255,Math.max(0,128+Math.round(d*127/displacementScale)));
  for (let row=0;row<height;row++) {
    const lat=Math.PI*(row/(height-1)-.5),y=Math.sin(lat);
    const r=row===0 || row===height-1 ? 0 : Math.cos(lat);
    const candidates=vortices.filter(v=>(y-v.y)**2<2*v.extent);
    for (let col=0;col<width;col++) {
      const x=r*cos[col],z=r*sin[col],i=offset+4*(row*width+col);
      data[i]=data[i+1]=data[i+2]=128;
      // Early rejection only. A displaced parcel can enter another storm.
      for (const v of candidates) {
        if (1-x*v.x-y*v.y-z*v.z>=v.extent) continue;
        const [a,b,c]=parcelOrigin(x,y,z,vortices);
        data[i]=encode(a-x); data[i+1]=encode(b-y); data[i+2]=encode(c-z);
        break;
      }
    }
  }
}
