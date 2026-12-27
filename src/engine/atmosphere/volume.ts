import type { AirSampler } from './parcel-air';
import { cloudSphere, sphereSample, type CloudSphere } from '../../cloud-sphere';
import { gases, gasThermodynamics, type PlanetAtmosphere } from '../../atmosphere';
import { rgbWavelengths, type Vec3 } from '../../space-scene';

const NA = 6.02214076e23;
const R = 8.314462618;
const finitePositive = (x: number) => Number.isFinite(x) && x > 0;
export interface HydrostaticInput {
  radiusM: number;
  gravity: number;
  temperatureK: number;
  pressurePa: number;
  topPressurePa: number;
  molarMassKg: number;
  // Explicit finite domain; an isothermal atmosphere in inverse-square
  // gravity cannot be hydrostatic all the way to vacuum at infinity.
  levels: number;
  // T(P)=max(minimumTemperatureK,T0*(P/P0)^lapseExponent).
  lapseExponent?: number;
  minimumTemperatureK?: number;
}
export interface HydrostaticProfile {
  input: Readonly<HydrostaticInput>;
  gm: number;
  gasConstant: number;
  boundaryRadiusM: Float64Array;
  centerRadiusM: Float64Array;
  boundaryPressurePa: Float64Array;
  volumePerSteradian: Float64Array;
  gasMassPerSteradian: Float64Array;
  // Gas-mass-weighted temperature in each finite volume.
  cellTemperatureK: Float64Array;
}

// Analytic log-pressure temperature profile and integrated geopotential.
function thermalProfile(input:Readonly<HydrostaticInput>){
  const t=input.temperatureK,k=input.lapseExponent??0,floor=input.minimumTemperatureK??t*.55;
  if(!Number.isFinite(k)||k<0||k>1||!finitePositive(floor)||floor>t)
    throw new RangeError('Invalid thermal profile');
  const cap=k>0?Math.log(t/floor)/k:Infinity;
  const integral=(x:number)=>{
    if(k===0) return t*x;
    const a=Math.min(x,cap);
    return -t*Math.expm1(-k*a)/k+floor*Math.max(0,x-cap);
  };
  const capIntegral=k>0?integral(cap):Infinity;
  const invert=(value:number)=>{
    if(k===0) return value/t;
    if(value>=capIntegral) return cap+(value-capIntegral)/floor;
    return -Math.log1p(-value*k/t)/k;
  };
  return {temperature:(x:number)=>Math.max(floor,t*Math.exp(-k*x)),integral,invert};
}

// Integrate dPhi = Rs T d(log(P0/P)) with inverse-square gravity.
// The zero-lapse default exactly reproduces the isothermal reference.
export function createHydrostaticProfile(input: HydrostaticInput): HydrostaticProfile {
  const {radiusM:r0, gravity:g0, temperatureK:t, pressurePa:p0,
    topPressurePa:pt, molarMassKg:m, levels:n} = input;
  if (![r0,g0,t,p0,pt,m].every(finitePositive) || pt >= p0 ||
      !Number.isInteger(n) || n < 2 || n > 256)
    throw new RangeError('Invalid hydrostatic input');
  const gasConstant = R/m, gm = g0*r0*r0;
  const thermal=thermalProfile(input);
  const binding = gm/(gasConstant*r0), logRange = Math.log(p0)-Math.log(pt);
  if (!finitePositive(gm) || !finitePositive(binding) || thermal.integral(logRange) >= binding)
    throw new RangeError('Requested top pressure is not reachable in a bound hydrostatic profile');
  const boundaryRadiusM = new Float64Array(n+1), boundaryPressurePa = new Float64Array(n+1);
  const centerRadiusM = new Float64Array(n), volumePerSteradian = new Float64Array(n);
  const gasMassPerSteradian = new Float64Array(n),cellTemperatureK=new Float64Array(n);
  const radiusAt = (x: number) => r0/(1-thermal.integral(x)/binding);
  const logAt = (r:number)=>thermal.invert(binding*(r-r0)/r);
  const densityAt = (r: number) => {
    const x=logAt(r);
    return p0*Math.exp(-x)/(gasConstant*thermal.temperature(x));
  };
  for (let k=0;k<=n;k++) {
    const x=logRange*k/n;
    boundaryRadiusM[k]=radiusAt(x);
    boundaryPressurePa[k]=k===n?pt:p0*Math.exp(-x);
  }
  // 4-point Gauss-Legendre quadrature of rho(r) r² dr in each cell.
  const nodes=[-.8611363115940526,-.3399810435848563,.3399810435848563,.8611363115940526];
  const weights=[.3478548451374538,.6521451548625461,.6521451548625461,.3478548451374538];
  for (let k=0;k<n;k++) {
    const a=boundaryRadiusM[k],b=boundaryRadiusM[k+1],d=b-a,mid=a+d/2;
    centerRadiusM[k]=radiusAt(logRange*(k+.5)/n);
    volumePerSteradian[k]=d*(a*a+a*b+b*b)/3;
    let mass=0,heat=0;
    for(let j=0;j<4;j++){
      const r=mid+d/2*nodes[j];
      const dm=weights[j]*densityAt(r)*r*r;
      mass+=dm;heat+=dm*thermal.temperature(logAt(r));
    }
    gasMassPerSteradian[k]=mass*d/2;
    cellTemperatureK[k]=heat/mass;
    if (![d,volumePerSteradian[k],gasMassPerSteradian[k]].every(finitePositive))
      throw new RangeError('Degenerate hydrostatic cell');
  }
  return {input:{...input},gm,gasConstant,boundaryRadiusM,boundaryPressurePa,
    centerRadiusM,volumePerSteradian,gasMassPerSteradian,cellTemperatureK};
}
export function referenceDensity(profile: HydrostaticProfile, r: number) {
  const p=profile.input;
  if (!Number.isFinite(r) || r<p.radiusM || r>profile.boundaryRadiusM[p.levels]) return 0;
  const thermal=thermalProfile(p);
  const x=thermal.invert(profile.gm/(profile.gasConstant*p.radiusM)*(r-p.radiusM)/r);
  return p.pressurePa*Math.exp(-x)/(profile.gasConstant*thermal.temperature(x));
}

export function referenceTemperature(profile:HydrostaticProfile,r:number){
  const p=profile.input;
  if(!Number.isFinite(r)||r<p.radiusM||r>profile.boundaryRadiusM[p.levels])
    throw new RangeError('Outside reference atmosphere');
  const thermal=thermalProfile(p);
  return thermal.temperature(thermal.invert(profile.gm/(profile.gasConstant*p.radiusM)*(r-p.radiusM)/r));
}

export interface ParticlePopulation {
  traceAbsorber?:boolean;
  // Absolute condensed/aerosol mass in kg, not an opacity mask.
  massKg: Float64Array;
  radiusM: number;
  materialDensity: number;
  extinctionEfficiency: Vec3;
  singleScatteringAlbedo: Vec3;
  // HG first moment, per wavelength; omitted means isotropic particles.
  asymmetry?: Vec3;
}
export interface AtmosphereVolume {
  profile: HydrostaticProfile;
  mesh: CloudSphere;
  cellCount: number;
  // Level-major layout: k * mesh.count + horizontal cell.
  gasMassKg: Float64Array;
  particles: ParticlePopulation[];
  // Optional species-resolved gas fields; gasMassKg is their summed diagnostic.
  gasComponents?: readonly {massKg: Float64Array; optical: GasOpticalProperties}[];
}
export function createAtmosphereVolume(profile: HydrostaticProfile, faceResolution: number): AtmosphereVolume {
  // Existing tangent basis is singular at exact poles on odd-sized faces.
  if (!Number.isInteger(faceResolution)||faceResolution<4||faceResolution>128||faceResolution%2)
    throw new RangeError('Expected an even cubed-sphere resolution from 4 to 128');
  const mesh=cloudSphere(faceResolution),cellCount=mesh.count*profile.input.levels;
  const gasMassKg=new Float64Array(cellCount);
  for(let k=0;k<profile.input.levels;k++)
    for(let i=0;i<mesh.count;i++) gasMassKg[k*mesh.count+i]=mesh.area[i]*profile.gasMassPerSteradian[k];
  return {profile,mesh,cellCount,gasMassKg,particles:[]};
}
export function cellVolume(volume: AtmosphereVolume, index: number) {
  if(!Number.isInteger(index)||index<0||index>=volume.cellCount) throw new RangeError('Invalid cell');
  return volume.mesh.area[index%volume.mesh.count]*volume.profile.volumePerSteradian[Math.floor(index/volume.mesh.count)];
}
export function addParticlePopulation(volume: AtmosphereVolume, properties: Omit<ParticlePopulation,'massKg'>) {
  if(!finitePositive(properties.radiusM)||!finitePositive(properties.materialDensity)||
     !properties.extinctionEfficiency.every(x=>Number.isFinite(x)&&x>=0)||
     !properties.singleScatteringAlbedo.every(x=>Number.isFinite(x)&&x>=0&&x<=1)||
     (properties.asymmetry!==undefined&&!properties.asymmetry.every(x=>Number.isFinite(x)&&Math.abs(x)<=.95)))
    throw new RangeError('Invalid particle optics');
  const population: ParticlePopulation={...properties,massKg:new Float64Array(volume.cellCount)};
  volume.particles.push(population);
  return population;
}
export interface GasOpticalProperties {
  // Mass-specific coefficients, m²/kg of carrier gas. Fixed composition in v1.
  scattering: Vec3;
  absorption: Vec3;
}
export function gasOpticalProperties(composition: PlanetAtmosphere['composition']): GasOpticalProperties {
  const total=composition.reduce((sum,x)=>sum+x.percent,0);
  if(!finitePositive(total)||composition.some(x=>!Number.isFinite(x.percent)||x.percent<0))
    throw new RangeError('Invalid gas composition');
  const normalized=composition.map(x=>({...x,percent:100*x.percent/total}));
  const molarMassKg=gasThermodynamics(normalized).molarMass/1000;
  const factor=NA*1e-31/molarMassKg;
  let rayleigh=0;
  const absorption:[number,number,number]=[0,0,0];
  for(const {gas,percent} of normalized){
    const entry=gases[gas],fraction=percent/100;
    rayleigh+=entry.rayleigh*fraction;
    if('absorption' in entry) for(let c=0;c<3;c++) absorption[c]+=entry.absorption[c]*fraction*factor;
  }
  const scattering=rgbWavelengths.map(w=>rayleigh*factor*(550/w)**4) as unknown as Vec3;
  return {scattering,absorption};
}
export function volumeFromAtmosphere(atmosphere: PlanetAtmosphere, radiusKm: number, gravity: number,
  temperatureC: number, topPressurePa: number, faceResolution=24, levels=24,
  thermal: Pick<HydrostaticInput,'lapseExponent'|'minimumTemperatureK'>={}) {
  const total=atmosphere.composition.reduce((sum,x)=>sum+x.percent,0);
  const optical=gasOpticalProperties(atmosphere.composition);
  const composition=atmosphere.composition.map(x=>({...x,percent:100*x.percent/total}));
  const profile=createHydrostaticProfile({radiusM:radiusKm*1000,gravity,temperatureK:temperatureC+273.15,
    pressurePa:atmosphere.pressureBar*1e5,topPressurePa,
    molarMassKg:gasThermodynamics(composition).molarMass/1000,levels,...thermal});
  return {volume:createAtmosphereVolume(profile,faceResolution),optical};
}
export interface MediumSample {
  extinction: Vec3;
  scattering: Vec3;
  emission: Vec3;
  traceExtinction?:number;
  // Molecular scattering and particle scattering times HG asymmetry.
  rayleighScattering?: Vec3;
  particleMoment?: Vec3;
}
const zero = (): MediumSample => ({extinction:[0,0,0],scattering:[0,0,0],emission:[0,0,0]});
export function sampleMedium(volume: AtmosphereVolume, gas: GasOpticalProperties, positionM: Vec3, sampler?:AirSampler,index=0): MediumSample {
  const {profile,mesh}=volume,r=Math.hypot(...positionM),n=profile.input.levels;
  if(!Number.isFinite(r)||r<profile.input.radiusM||r>profile.boundaryRadiusM[n]) return zero();
  const direction:Vec3=[positionM[0]/r,positionM[1]/r,positionM[2]/r];
  const horizontal=sphereSample(mesh,direction);
  const centers=profile.centerRadiusM;
  let hi=0;
  while(hi<n-1&&centers[hi]<r) hi++;
  const lo=Math.max(0,hi-1);
  const t=hi===lo?0:Math.max(0,Math.min(1,(r-centers[lo])/(centers[hi]-centers[lo])));
  function interpolate(field: Float64Array, relativeGas: boolean) {
    let result=0;
    for(let j=0;j<4;j++){
      const i=horizontal.indices[j],a=lo*mesh.count+i,b=hi*mesh.count+i;
      const divisor=(k:number,index:number)=>relativeGas?
        mesh.area[i]*profile.gasMassPerSteradian[k]:cellVolume(volume,index);
      const low=field[a]/divisor(lo,a),high=field[b]/divisor(hi,b);
      result+=horizontal.weights[j]*(low+(high-low)*t);
    }
    if(!Number.isFinite(result)||result<0) throw new RangeError('Invalid optical mass field');
    return result;
  }
  // Exact baseline profile; mass perturbations are interpolated relative
  // to each cell's initialized gas mass. This is an optical reconstruction,
  // not a conservative remap of the simulation fields.
  const baseDensity=referenceDensity(profile,r);
  const extinction:[number,number,number]=[0,0,0],scattering:[number,number,number]=[0,0,0];
  const rayleighScattering:[number,number,number]=[0,0,0],particleMoment:[number,number,number]=[0,0,0];
  // Resolve gas optics by species after phase transfer, rather than leaving
  // condensed vapor's absorption in a fixed-composition carrier.
  const components=volume.gasComponents??[{massKg:volume.gasMassKg,optical:gas}];
  if(sampler){
    sampler.air.sensible[index]=baseDensity*interpolate(sampler.sensibleJ,true);
    sampler.air.capacity[index]=baseDensity*interpolate(sampler.capacity,true);
  }
  for(let g=0;g<components.length;g++){
    const component=components[g];
    const density=baseDensity*interpolate(component.massKg,true);
    if(sampler)sampler.air.gas[g][index]=density;
    for(let c=0;c<3;c++){
      const scatter=density*component.optical.scattering[c];
      scattering[c]+=scatter;
      rayleighScattering[c]+=scatter;
      extinction[c]+=scatter+density*component.optical.absorption[c];
    }
  }
  let traceExtinction=0;
  for(const p of volume.particles){
    const scale=3*interpolate(p.massKg,false)/(4*p.materialDensity*p.radiusM);
    if(p.traceAbsorber)traceExtinction+=scale;
    for(let c=0;c<3;c++){
      const beta=scale*p.extinctionEfficiency[c];
      extinction[c]+=beta;
      const scatter=beta*p.singleScatteringAlbedo[c];
      scattering[c]+=scatter;
      particleMoment[c]+=scatter*(p.asymmetry?.[c]??0);
    }
  }
  return {extinction,scattering,rayleighScattering,particleMoment,traceExtinction,emission:[0,0,0]};
}

export interface RayIntegral { transmission: Vec3; radiance: Vec3; samples: number; }
// Front-to-back transfer through a segment with piecewise constant extinction
// and source per unit length. Source may include external single scattering;
// it must already account for illumination along the light path.
export function integrateMediumRay(originM: Vec3, direction: Vec3, startM: number, endM: number,
  maxStepM: number, sample: (positionM: Vec3)=>MediumSample,
  source: (positionM: Vec3, medium: MediumSample)=>Vec3 = (_p,m)=>m.emission): RayIntegral {
  const length=Math.hypot(...direction);
  if(!finitePositive(length)||!originM.every(Number.isFinite)||!Number.isFinite(startM)||
     !Number.isFinite(endM)||startM<0||endM<startM||!finitePositive(maxStepM))
    throw new RangeError('Invalid ray segment');
  const steps=Math.ceil((endM-startM)/maxStepM);
  if(steps>1000000) throw new RangeError('Reference integration sample budget exceeded');
  const transmission:[number,number,number]=[1,1,1],radiance:[number,number,number]=[0,0,0];
  if(!steps) return {transmission,radiance,samples:0};
  const ds=(endM-startM)/steps;
  for(let i=0;i<steps;i++){
    const s=(startM+(i+.5)*ds)/length;
    const p:Vec3=[originM[0]+direction[0]*s,originM[1]+direction[1]*s,originM[2]+direction[2]*s];
    const m=sample(p),j=source(p,m);
    for(let c=0;c<3;c++){
      const beta=m.extinction[c];
      if(!Number.isFinite(beta)||beta<0||!Number.isFinite(j[c])||j[c]<0)
        throw new RangeError('Invalid optical coefficient');
      const tau=beta*ds,through=Math.exp(-tau);
      const weight=beta>0&&tau>0?-Math.expm1(-tau)/beta:ds;
      radiance[c]+=transmission[c]*j[c]*weight;
      transmission[c]*=through;
    }
  }
  return {transmission,radiance,samples:steps};
}

// Clip the visible medium to the atmosphere and opaque reference sphere.
// Works for cameras outside or inside the atmosphere; no back-side leakage.
export function visibleAtmosphereSegment(volume: AtmosphereVolume, originM: Vec3, direction: Vec3): [number,number]|undefined {
  const length=Math.hypot(...direction);
  if(!finitePositive(length)||!originM.every(Number.isFinite)) throw new RangeError('Invalid ray');
  const d=direction.map(x=>x/length);
  const along=originM.reduce((sum,x,i)=>sum+x*d[i],0);
  const closest=Math.hypot(...originM.map((x,i)=>x-along*d[i]));
  const ground=volume.profile.input.radiusM,top=volume.profile.boundaryRadiusM[volume.profile.input.levels];
  if(Math.hypot(...originM)<ground||closest>=top) return;
  const outer=Math.sqrt((top-closest)*(top+closest));
  const start=Math.max(0,-along-outer);
  let end=-along+outer;
  if(closest<ground){
    const inner=Math.sqrt((ground-closest)*(ground+closest)),hit=-along-inner;
    if(hit>=start) end=Math.min(end,hit);
  }
  if(end>start) return [start,end];
}
