import { gases, gasThermodynamics, type PlanetAtmosphere } from '../../atmosphere';
import { saturationBar, volatileSpecies, type Volatile } from '../../planet-formation';
import { latentHeatJkg } from '../../cloud-physics';
import { addParticlePopulation, cellVolume, gasOpticalProperties,
  type AtmosphereVolume, type ParticlePopulation } from './volume';

const R=8.314462618;
type Gas=keyof typeof gases;
const positive=(x:number)=>Number.isFinite(x)&&x>0;
const nonnegative=(x:number)=>Number.isFinite(x)&&x>=0;
const sum=(a:Float64Array)=>a.reduce((s,x)=>s+x,0);
export interface GasField { species:Gas; massKg:Float64Array; molarMassKg:number; }
export interface CondensateField {
  species:Volatile;
  vapor:GasField;
  particles:ParticlePopulation;
  // Constant reference latent energy keeps the reduced energy budget closed.
  latentJkg:number;
  settlingMps:number;
  depositedKg:Float64Array;
  depositedSensibleJ:Float64Array;
}
export interface AtmosphericState {
  volume:AtmosphereVolume;
  gases:GasField[];
  traceMassKg:Float64Array[];
  condensates:CondensateField[];
  sensibleJ:Float64Array;
  heatCapacityJkgK:number;
  timeSeconds:number;
}
const materialDensity:Record<Volatile,number>={water:940,methane:510,ammonia:760,carbonDioxide:1450};
export interface MicrophysicsOptions {
  particleRadiusM?:number;
  settlingMps?:number;
}
// Fixed-radius finite-volume reference dynamics. All phases use one constant
// specific heat and each volatile one reference latent heat. This closes a
// reduced sensible+latent energy budget, not a full compressible energy equation.
export function createAtmosphericState(volume:AtmosphereVolume, composition:PlanetAtmosphere['composition'],
  options:MicrophysicsOptions={}):AtmosphericState {
  if(volume.gasComponents||volume.particles.length) throw new RangeError('Expected a fresh atmosphere volume');
  const total=composition.reduce((s,x)=>s+x.percent,0);
  if(!positive(total)||composition.some(x=>!nonnegative(x.percent))) throw new RangeError('Invalid composition');
  const radius=options.particleRadiusM??10e-6,settling=options.settlingMps??.02;
  if(!positive(radius)||!nonnegative(settling)) throw new RangeError('Invalid particle parameters');
  const normalized=composition.map(x=>({...x,percent:100*x.percent/total}));
  const thermo=gasThermodynamics(normalized);
  if(Math.abs(thermo.molarMass/1000-volume.profile.input.molarMassKg)>1e-8*volume.profile.input.molarMassKg)
    throw new RangeError('Composition does not match hydrostatic reference');
  const heatCapacityJkgK=thermo.cp-thermo.gasConstant;
  if(!positive(heatCapacityJkgK)) throw new RangeError('Invalid heat capacity');
  const fields:GasField[]=[];
  for(const species of Object.keys(gases) as Gas[]){
    const moleFraction=normalized.filter(x=>x.gas===species).reduce((s,x)=>s+x.percent/100,0);
    if(moleFraction<=0) continue;
    const fraction=moleFraction*gases[species].molarMass/thermo.molarMass;
    fields.push({species,molarMassKg:gases[species].molarMass/1000,
      massKg:Float64Array.from(volume.gasMassKg,x=>x*fraction)});
  }
  const condensates:CondensateField[]=[];
  for(const species of volatileSpecies){
    const vapor=fields.find(x=>x.species===species);
    if(!vapor) continue;
    condensates.push({species,vapor,particles:addParticlePopulation(volume,{
      radiusM:radius,materialDensity:materialDensity[species],
      extinctionEfficiency:[2,2,2],singleScatteringAlbedo:[1,1,1],asymmetry:[.75,.75,.75]}),
      latentJkg:latentHeatJkg(species,volume.profile.input.temperatureK),settlingMps:settling,
      depositedKg:new Float64Array(volume.mesh.count),depositedSensibleJ:new Float64Array(volume.mesh.count)});
  }
  volume.gasComponents=fields.map(f=>({massKg:f.massKg,optical:gasOpticalProperties([{gas:f.species,percent:100}])}));
  const sensibleJ=Float64Array.from(volume.gasMassKg,(x,i)=>x*heatCapacityJkgK*volume.profile.cellTemperatureK[Math.floor(i/volume.mesh.count)]);
  const state={volume,gases:fields,condensates,traceMassKg:[],sensibleJ,heatCapacityJkgK,timeSeconds:0};
  syncGasMass(state);
  return state;
}
export function syncGasMass(state:AtmosphericState){
  const out=state.volume.gasMassKg;
  out.fill(0);
  for(const g of state.gases) for(let i=0;i<out.length;i++) out[i]+=g.massKg[i];
}
function totalCellMass(state:AtmosphericState,i:number){
  let mass=0;
  for(const g of state.gases) mass+=g.massKg[i];
  for(const c of state.condensates) mass+=c.particles.massKg[i];
  return mass;
}
export function cellThermodynamics(state:AtmosphericState,i:number){
  const volume=cellVolume(state.volume,i),mass=totalCellMass(state,i);
  const heatCapacity=mass*state.heatCapacityJkgK;
  const temperatureK=heatCapacity>0?state.sensibleJ[i]/heatCapacity:0;
  let moles=0,gasMass=0;
  for(const g of state.gases){moles+=g.massKg[i]/g.molarMassKg;gasMass+=g.massKg[i];}
  return {temperatureK,pressurePa:moles*R*temperatureK/volume,densityKgM3:gasMass/volume,
    heatCapacityJPerK:heatCapacity};
}
// Prescribed heat source; rejects a negative absolute temperature rather than
// silently clipping energy. Caller owns the external forcing budget.
export function addCellHeat(state:AtmosphericState,i:number,joules:number){
  const t=cellThermodynamics(state,i);
  const next=state.sensibleJ[i]+joules;
  if(!Number.isFinite(joules)||!Number.isFinite(next)||next<t.heatCapacityJPerK)
    throw new RangeError('Invalid cell heat input');
  state.sensibleJ[i]=next;
}
// Exact partial pressure from the species' mole count, not from a fixed
// reference mixing ratio. Coupled temperature changes follow latent transfer.
export function equilibrateCondensates(state:AtmosphericState,dt:number,relaxationSeconds=0){
  if(!nonnegative(dt)||!nonnegative(relaxationSeconds)) throw new RangeError('Invalid phase step');
  if(dt===0) return;
  const rate=relaxationSeconds===0?1:-Math.expm1(-dt/relaxationSeconds);
  for(let i=0;i<state.volume.cellCount;i++){
    const capacity=totalCellMass(state,i)*state.heatCapacityJkgK;
    if(capacity<=0) continue;
    const volume=cellVolume(state.volume,i);
    for(const c of state.condensates){
      const vapor=c.vapor.massKg[i],condensed=c.particles.massKg[i];
      if(vapor+condensed<=0) continue;
      const temperature=state.sensibleJ[i]/capacity;
      const latent=c.latentJkg;
      const residual=(transfer:number)=>{
        const t=temperature+latent*transfer/capacity;
        const partial=(vapor-transfer)*R*t/(c.vapor.molarMassKg*volume);
        return partial-saturationBar(c.species,t)*1e5;
      };
      const initial=residual(0);
      if(initial===0) continue;
      // Negative transfer evaporates; bound cooling to >=1 K. Positive
      // transfer condenses at most the available vapor.
      let lo=initial>0?0:-Math.min(condensed,Math.max(0,(temperature-1)*capacity/latent));
      let hi=initial>0?vapor:0;
      if(hi===lo) continue;
      let transfer:number;
      if(residual(lo)<=0) transfer=lo;
      else if(residual(hi)>=0) transfer=hi;
      else {
        for(let j=0;j<48;j++){
          const mid=lo+(hi-lo)/2;
          if(residual(mid)>0) lo=mid;else hi=mid;
        }
        transfer=(lo+(hi-lo)/2);
      }
      transfer*=rate;
      c.vapor.massKg[i]-=transfer;
      c.particles.massKg[i]+=transfer;
      state.sensibleJ[i]+=latent*transfer;
    }
  }
  syncGasMass(state);
}

interface Transfer { from:number; to:number; ratePerSecond:number; }
function substeps(transfers:readonly Transfer[],cells:number,dt:number){
  const outgoing=new Float64Array(cells);
  for(const e of transfers) outgoing[e.from]+=e.ratePerSecond;
  let maximum=0;
  for(const x of outgoing) maximum=Math.max(maximum,x);
  const steps=Math.max(1,Math.ceil(maximum*dt/.5));
  if(!Number.isFinite(steps)||steps>10000) throw new RangeError('Transport CFL budget exceeded');
  return steps;
}
function transport(fields:readonly Float64Array[],transfers:readonly Transfer[],dt:number,cells:number){
  if(!transfers.length||!dt) return;
  const steps=substeps(transfers,cells,dt),ds=dt/steps;
  const next=fields.map(f=>new Float64Array(f.length));
  for(let step=0;step<steps;step++){
    fields.forEach((f,k)=>next[k].set(f));
    for(const e of transfers){
      const f=e.ratePerSecond*ds;
      for(let k=0;k<fields.length;k++){
        const amount=fields[k][e.from]*f;
        next[k][e.from]-=amount;
        next[k][e.to]+=amount;
      }
    }
    fields.forEach((f,k)=>f.set(next[k]));
  }
}
export interface PrescribedFlow {
  // Positive = radially outward; interface-major, including both boundaries.
  radialMps?:Float64Array;
  // Positive = mesh.edges[e].i -> .j; level-major.
  edgeMps?:Float64Array;
}
// Conservative upwind finite-volume advection on actual spherical face areas.
// This is prescribed kinematic flow, not yet prognostic momentum/pressure work.
export function advectAtmosphere(state:AtmosphericState,flow:PrescribedFlow,dt:number){
  if(!nonnegative(dt)) throw new RangeError('Invalid transport step');
  const {volume:v}=state,{mesh,profile}=v,n=mesh.count,nz=profile.input.levels;
  const transfers:Transfer[]=[];
  function add(a:number,b:number,area:number,speed:number){
    if(!Number.isFinite(speed)) throw new RangeError('Invalid velocity');
    if(!speed) return;
    const from=speed>0?a:b,to=speed>0?b:a;
    transfers.push({from,to,ratePerSecond:Math.abs(speed)*area/cellVolume(v,from)});
  }
  const radial=flow.radialMps;
  if(radial){
    if(radial.length!==(nz+1)*n) throw new RangeError('Invalid radial field');
    for(let i=0;i<n;i++) if(radial[i]!==0||radial[nz*n+i]!==0)
      throw new RangeError('Boundary gas flux must be zero');
    for(let k=1;k<nz;k++) for(let i=0;i<n;i++)
      add((k-1)*n+i,k*n+i,mesh.area[i]*profile.boundaryRadiusM[k]**2,radial[k*n+i]);
  }
  const horizontal=flow.edgeMps;
  if(horizontal){
    const ne=mesh.edges.length;
    if(horizontal.length!==nz*ne) throw new RangeError('Invalid edge field');
    for(let k=0;k<nz;k++){
      const a=profile.boundaryRadiusM[k],b=profile.boundaryRadiusM[k+1];
      for(let e=0;e<ne;e++){
        const edge=mesh.edges[e];
        add(k*n+edge.i,k*n+edge.j,edge.length*(b-a)*(b+a)/2,horizontal[k*ne+e]);
      }
    }
  }
  const fields=[...state.gases.map(g=>g.massKg),...state.condensates.map(c=>c.particles.massKg),...state.traceMassKg,state.sensibleJ];
  transport(fields,transfers,dt,v.cellCount);
  syncGasMass(state);
}
// Sedimentation is separate from gas advection. The bottom reservoir receives
// both deposited mass and its sensible energy; the top has zero influx.
export function sedimentCondensates(state:AtmosphericState,dt:number){
  if(!nonnegative(dt)) throw new RangeError('Invalid sedimentation step');
  if(!dt) return;
  const v=state.volume,{mesh,profile}=v,n=mesh.count,nz=profile.input.levels;
  for(const c of state.condensates){
    if(!nonnegative(c.settlingMps)) throw new RangeError('Invalid settling velocity');
    if(!c.settlingMps) continue;
    const rates=Array.from({length:nz},(_,k)=>c.settlingMps*profile.boundaryRadiusM[k]**2/profile.volumePerSteradian[k]);
    const steps=Math.max(1,Math.ceil(Math.max(...rates)*dt/.5));
    if(!Number.isFinite(steps)||steps>10000) throw new RangeError('Sedimentation CFL budget exceeded');
    const ds=dt/steps;
    const masses=c.particles.massKg;
    const nextMass=new Float64Array(v.cellCount),nextHeat=new Float64Array(v.cellCount);
    for(let step=0;step<steps;step++){
      nextMass.set(masses);nextHeat.set(state.sensibleJ);
      for(let k=0;k<nz;k++) for(let j=0;j<n;j++){
        const i=k*n+j,amount=masses[i]*rates[k]*ds;
        if(!amount) continue;
        const specific=state.sensibleJ[i]/totalCellMass(state,i);
        const heat=amount*specific;
        nextMass[i]-=amount;nextHeat[i]-=heat;
        if(k>0){nextMass[i-n]+=amount;nextHeat[i-n]+=heat;}
        else{c.depositedKg[j]+=amount;c.depositedSensibleJ[j]+=heat;}
      }
      masses.set(nextMass);state.sensibleJ.set(nextHeat);
    }
  }
}
export function atmosphericBudget(state:AtmosphericState){
  const speciesKg:Partial<Record<Gas,number>>={};
  let energyJ=sum(state.sensibleJ);
  for(const g of state.gases) speciesKg[g.species]=sum(g.massKg);
  for(const c of state.condensates){
    speciesKg[c.species]=(speciesKg[c.species]??0)+sum(c.particles.massKg)+sum(c.depositedKg);
    energyJ+=sum(c.vapor.massKg)*c.latentJkg+sum(c.depositedSensibleJ);
  }
  return {speciesKg,energyJ};
}
export function advanceAtmosphere(state:AtmosphericState,dt:number,flow:PrescribedFlow={},relaxationSeconds=0){
  if(!nonnegative(dt)||!nonnegative(relaxationSeconds)) throw new RangeError('Invalid atmosphere step');
  advectAtmosphere(state,flow,dt);
  equilibrateCondensates(state,dt/2,relaxationSeconds);
  sedimentCondensates(state,dt);
  equilibrateCondensates(state,dt/2,relaxationSeconds);
  state.timeSeconds+=dt;
}
