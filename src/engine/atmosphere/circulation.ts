import { sphereGradient } from '../../cloud-sphere';
import { advanceCloudWind } from '../../cloud-physics';
import type { Vec3 } from '../../space-scene';
import { cellVolume } from './volume';
import { addCellHeat, advanceAtmosphere, cellThermodynamics,
  type AtmosphericState, type PrescribedFlow } from './dynamics';

const dot=(a:Vec3,b:Vec3)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const positive=(x:number)=>Number.isFinite(x)&&x>0;
export interface CirculationOptions {
  rotationHours:number;
  horizontalDragSeconds?:number;
  verticalDragSeconds?:number;
  maxHorizontalMps?:number;
  maxVerticalMps?:number;
  maxStepSeconds?:number;
  phaseRelaxationSeconds?:number;
}
export interface Circulation {
  state:AtmosphericState;
  options:Required<CirculationOptions>;
  eastMps:Float64Array;
  northMps:Float64Array;
  radialMps:Float64Array;
  edgeMps:Float64Array;
  // External heat added through relaxRadiativeTemperature, signed joules.
  externalHeatJ:number;
}
export function createCirculation(state:AtmosphericState,options:CirculationOptions):Circulation {
  const o:Required<CirculationOptions>={rotationHours:options.rotationHours,
    horizontalDragSeconds:options.horizontalDragSeconds??21600,
    verticalDragSeconds:options.verticalDragSeconds??300,
    maxHorizontalMps:options.maxHorizontalMps??150,
    maxVerticalMps:options.maxVerticalMps??10,
    maxStepSeconds:options.maxStepSeconds??30,
    phaseRelaxationSeconds:options.phaseRelaxationSeconds??600};
  if(![o.rotationHours,o.horizontalDragSeconds,o.verticalDragSeconds,o.maxHorizontalMps,
    o.maxVerticalMps,o.maxStepSeconds].every(positive)||
    !Number.isFinite(o.phaseRelaxationSeconds)||o.phaseRelaxationSeconds<0)
    throw new RangeError('Invalid circulation options');
  const v=state.volume,nz=v.profile.input.levels;
  return {state,options:o,eastMps:new Float64Array(v.cellCount),northMps:new Float64Array(v.cellCount),
    radialMps:new Float64Array((nz+1)*v.mesh.count),edgeMps:new Float64Array(nz*v.mesh.edges.length),externalHeatJ:0};
}
function diagnostics(c:Circulation){
  const v=c.state.volume,{profile,mesh}=v,n=mesh.count;
  const pressureAnomaly=new Float64Array(v.cellCount),densityAnomaly=new Float64Array(v.cellCount);
  const inertia=new Float64Array(v.cellCount),soundSpeed=new Float64Array(v.cellCount);
  for(let i=0;i<v.cellCount;i++){
    const k=Math.floor(i/n),t=cellThermodynamics(c.state,i);
    const referenceDensity=profile.gasMassPerSteradian[k]/profile.volumePerSteradian[k];
    const referencePressure=referenceDensity*profile.gasConstant*profile.cellTemperatureK[k];
    const loadedDensity=t.heatCapacityJPerK/c.state.heatCapacityJkgK/cellVolume(v,i);
    if(!positive(loadedDensity)||!positive(t.densityKgM3)||!positive(t.temperatureK)||!positive(t.pressurePa))
      throw new RangeError('Circulation requires a positive continuum gas state');
    pressureAnomaly[i]=t.pressurePa-referencePressure;
    densityAnomaly[i]=loadedDensity-referenceDensity;
    // Remove numerical cancellation at the exact initialized reference.
    if(Math.abs(pressureAnomaly[i])<referencePressure*1e-13) pressureAnomaly[i]=0;
    if(Math.abs(densityAnomaly[i])<referenceDensity*1e-13) densityAnomaly[i]=0;
    inertia[i]=loadedDensity;
    const rs=t.pressurePa/(t.densityKgM3*t.temperatureK);
    soundSpeed[i]=Math.sqrt((1+rs/c.state.heatCapacityJkgK)*t.pressurePa/t.densityKgM3);
  }
  return {pressureAnomaly,densityAnomaly,inertia,soundSpeed};
}

// Reduced rotating pressure-gradient dynamics, well-balanced at the discrete
// reference state. Momentum advection, pressure work, acoustic solver and
// nontraditional Coriolis terms are intentionally not modeled here.
export function updateCirculationWind(c:Circulation,dt:number):PrescribedFlow {
  if(!Number.isFinite(dt)||dt<0) throw new RangeError('Invalid wind step');
  const {state,options:o}=c,{mesh,profile}=state.volume,n=mesh.count,nz=profile.input.levels;
  const {pressureAnomaly:p,densityAnomaly:rho,inertia}=diagnostics(c);
  const drag=1/o.horizontalDragSeconds,verticalDecay=Math.exp(-dt/o.verticalDragSeconds);
  for(let k=0;k<nz;k++){
    const radius=profile.centerRadiusM[k],level=p.subarray(k*n,(k+1)*n);
    for(let i=0;i<n;i++){
      const j=k*n+i,[east,south]=sphereGradient(mesh,level,i);
      const ax=-east/(radius*inertia[j]),ay=south/(radius*inertia[j]);
      // The inherited cubed sphere has south-positive y and tangent basis.
      const [u,w]=advanceCloudWind(c.eastMps[j],c.northMps[j],ax,ay,
        -mesh.points[i][1],o.rotationHours,drag,dt,o.maxHorizontalMps);
      c.eastMps[j]=u;c.northMps[j]=w;
    }
    for(let e=0;e<mesh.edges.length;e++){
      const edge=mesh.edges[e],a=k*n+edge.i,b=k*n+edge.j;
      const normal=edge.normal;
      c.edgeMps[k*mesh.edges.length+e]=.5*(
        c.eastMps[a]*dot(mesh.east[edge.i],normal)-c.northMps[a]*dot(mesh.south[edge.i],normal)+
        c.eastMps[b]*dot(mesh.east[edge.j],normal)-c.northMps[b]*dot(mesh.south[edge.j],normal));
    }
  }
  // Vertical pressure-force residual plus gravity on density perturbations.
  // Subtracting the discrete reference balances the unforced initial state
  // even when layer averages differ from point values at the centers.
  c.radialMps.fill(0,0,n);c.radialMps.fill(0,nz*n);
  for(let k=1;k<nz;k++){
    const r=profile.boundaryRadiusM[k],dr=profile.centerRadiusM[k]-profile.centerRadiusM[k-1];
    const gravity=profile.gm/(r*r);
    for(let i=0;i<n;i++){
      const a=(k-1)*n+i,b=k*n+i,j=k*n+i;
      const acceleration=(-(p[b]-p[a])/dr-gravity*.5*(rho[a]+rho[b]))/(.5*(inertia[a]+inertia[b]));
      const target=acceleration*o.verticalDragSeconds;
      const velocity=c.radialMps[j]*verticalDecay+target*(1-verticalDecay);
      c.radialMps[j]=Math.max(-o.maxVerticalMps,Math.min(o.maxVerticalMps,velocity));
    }
  }
  return {edgeMps:c.edgeMps,radialMps:c.radialMps};
}

// Explicitly parameterized Newtonian thermal forcing, not radiative transfer.
// A caller may derive the target from illumination or a climate model.
// Record heat separately so the reduced internal+latent budget can be checked.
export function relaxRadiativeTemperature(c:Circulation,dt:number,timescaleSeconds:number,
  target:(direction:Vec3,radiusM:number,referenceK:number)=>number){
  if(!Number.isFinite(dt)||dt<0||!positive(timescaleSeconds)) throw new RangeError('Invalid thermal forcing');
  const {volume:v}=c.state,n=v.mesh.count,rate=-Math.expm1(-dt/timescaleSeconds);
  const changes=new Float64Array(v.cellCount);
  for(let i=0;i<v.cellCount;i++){
    const k=Math.floor(i/n),t=cellThermodynamics(c.state,i);
    const desired=target(v.mesh.points[i%n],v.profile.centerRadiusM[k],v.profile.cellTemperatureK[k]);
    if(!Number.isFinite(desired)||desired<1) throw new RangeError('Invalid target temperature');
    changes[i]=(desired-t.temperatureK)*t.heatCapacityJPerK*rate;
  }
  for(let i=0;i<v.cellCount;i++){
    addCellHeat(c.state,i,changes[i]);c.externalHeatJ+=changes[i];
  }
}
function stableStep(c:Circulation){
  const {volume:v}=c.state,{profile,mesh}=v,n=mesh.count,nz=profile.input.levels;
  const {soundSpeed}=diagnostics(c);
  let step=c.options.maxStepSeconds;
  // Conservative acoustic-scale outer step, separate from the donor CFL
  // limiter in transport. This is a heuristic stability guard, not a proof.
  for(let k=0;k<nz;k++){
    const dz=profile.boundaryRadiusM[k+1]-profile.boundaryRadiusM[k];
    for(let i=0;i<n;i++){
      const horizontal=profile.centerRadiusM[k]*Math.sqrt(mesh.area[i]);
      step=Math.min(step,.2*Math.min(horizontal,dz)/(soundSpeed[k*n+i]+Math.max(c.options.maxHorizontalMps,c.options.maxVerticalMps)));
    }
  }
  if(!positive(step)) throw new RangeError('Invalid circulation step limit');
  return step;
}
export interface ThermalForcing {
  timescaleSeconds:number;
  target:(direction:Vec3,radiusM:number,referenceK:number)=>number;
}
// Integrate autonomous pressure/buoyancy-driven winds and conservative
// species transport. The velocity cap is a reduced-model parameter, not a
// physical shock or turbulent dissipation model.
export function advanceCirculation(c:Circulation,dt:number,forcing?:ThermalForcing){
  if(!Number.isFinite(dt)||dt<0) throw new RangeError('Invalid circulation interval');
  let remaining=dt,steps=0;
  while(remaining>0){
    if(++steps>20000) throw new RangeError('Circulation substep budget exceeded');
    const ds=Math.min(remaining,stableStep(c));
    if(forcing) relaxRadiativeTemperature(c,ds/2,forcing.timescaleSeconds,forcing.target);
    const flow=updateCirculationWind(c,ds);
    advanceAtmosphere(c.state,ds,flow,c.options.phaseRelaxationSeconds);
    if(forcing) relaxRadiativeTemperature(c,ds/2,forcing.timescaleSeconds,forcing.target);
    remaining-=ds;
    if(remaining<dt*1e-14) remaining=0;
  }
  return steps;
}
