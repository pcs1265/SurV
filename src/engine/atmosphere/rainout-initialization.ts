import { cloudPhaseStep,saturationMassFraction } from '../../cloud-physics';
import { cellThermodynamics,syncGasMass,type AtmosphericState } from './dynamics';

// Reduced initialization, not a time integration: prescribe the thermal
// profile and partition the initially well-mixed volatile inventory into
// ambient vapor, suspended parcel condensate, and the rainout reservoir.
// The closure is inherited from the existing lifted-cloud column, not an
// opacity adjustment. Thermal energy is set by the imposed temperature.
export function initializeRainoutColumns(state:AtmosphericState){
  const {volume:v}=state,{profile:p,mesh}=v,n=mesh.count,nz=p.input.levels;
  if(state.timeSeconds!==0||state.condensates.some(c=>c.particles.massKg.some(x=>x!==0)||c.depositedKg.some(x=>x!==0)))
    throw new RangeError('Rainout initialization requires a fresh atmosphere');
  const temperature=Float64Array.from(state.sensibleJ,(_,i)=>cellThermodynamics(state,i).temperatureK);
  const scaleHeight=p.gasConstant*p.input.temperatureK/p.input.gravity;
  // Fraction of air occupied by ascending saturated parcels; same reduced
  // column-average suspended fraction as liftedCloudColumn. Not calibrated
  // to observations; must be validated before this path becomes default.
  const plumeFraction=.035;
  for(const c of state.condensates){
    for(let j=0;j<n;j++){
      const boundary=c.vapor.massKg[j]/v.gasMassKg[j];
      let vapor=boundary,cloud=0;
      for(let k=0;k<nz;k++){
        const i=k*n+j,referenceMass=v.gasMassKg[i],inventory=c.vapor.massKg[i];
        const pressure=cellThermodynamics(state,i).pressurePa/1e5;
        const saturation=saturationMassFraction(c.species,temperature[i],pressure,p.input.molarMassKg*1000);
        const dz=(p.boundaryRadiusM[k+1]-p.boundaryRadiusM[k])/scaleHeight;
        const ambient=Math.min(boundary,.60*saturation);
        // Substep the parcel so the result is not determined by the coarse
        // radial cell spacing. Vapor is carried upward, not reset per cell.
        const steps=Math.max(1,Math.ceil(dz/.025));
        const dh=dz/steps,entrainment=-Math.expm1(-dh/.95),fallout=-Math.expm1(-dh/.32);
        let meanVapor=0,meanCloud=0;
        for(let step=0;step<steps;step++){
          vapor+=(ambient-vapor)*entrainment;
          cloud*=1-entrainment;
          const next=cloudPhaseStep(vapor,cloud,saturation,1,1,fallout);
          vapor=next.vapor;cloud=next.condensed;
          meanVapor+=vapor/steps;meanCloud+=cloud/steps;
        }
        const retainedVapor=Math.min(inventory,referenceMass*((1-plumeFraction)*ambient+plumeFraction*meanVapor));
        const suspended=Math.min(inventory-retainedVapor,referenceMass*plumeFraction*meanCloud);
        const rainout=inventory-retainedVapor-suspended;
        c.vapor.massKg[i]=retainedVapor;c.particles.massKg[i]=suspended;
        c.depositedKg[j]+=rainout;
        const sensible=rainout*state.heatCapacityJkgK*temperature[i];
        c.depositedSensibleJ[j]+=sensible;
        state.sensibleJ[i]-=sensible;
      }
    }
  }
  syncGasMass(state);
}
