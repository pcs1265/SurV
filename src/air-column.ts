import { addVortexWind, createVortexField } from './atmospheric-vortices';
import { advanceCloudWind, clamp, diagnosticWind, type CloudPhysics } from './cloud-physics';
import { cloudSphere, makeSphereFlux, mixSphereColumns, sphereAtlasMap, sphereGradient, sphereMixing, updateSphereFlux } from './cloud-sphere';
import { irradiatedTemperature } from './planet-formation';
import type { PlanetAppearance } from './space-scene';
import { mix, TAU } from './spherical-noise';
import { deckPoint, jetAt, zonalFlow } from './zonal-flow';

export const cloudStepSeconds = 1125;
export const windInterval = 4;
export const circulationResolution = (width:number) => Math.max(4,Math.min(48,Math.round(width/12)*2));

export function hasDeepAtmosphere(planet: PlanetAppearance) {
  return !!planet.physical?.body.buried && planet.physical.pressureBar > 0;
}

// The carrier exists independently of condensation. Its edge fluxes and
// vertical exchange apply to every chemical tracer in the same time step.
export function createAirColumn(planet: PlanetAppearance, width: number, height: number, reference?: CloudPhysics) {
  const physical = planet.physical;
  if (!reference && !hasDeepAtmosphere(planet)) throw new RangeError('Missing atmospheric state');
  const radius = (reference?.radiusKm ?? physical!.radiusKm)*1000;
  const R = reference ? 8314.462618/reference.meanMolarMass : physical!.climate.gasConstant;
  const temperature = reference?.temperatureK ?? physical!.meanTemperatureK;
  const pressure = reference?.pressureBar ?? physical!.pressureBar;
  const hours = reference?.rotationHours ?? TAU/(3600*physical!.climate.omega);
  const contrast = clamp((reference?.thermalContrastK ?? physical!.temperatureContrast)*.21,1,temperature*.22);
  const sound = Math.sqrt(1.4*R*temperature);
  const speed = clamp(Math.sqrt(R*contrast)*.17,1,sound*.25);
  const drag = 1/(3600*(4+30*pressure/(pressure+.3)));
  const mesh = cloudSphere(circulationResolution(width));
  const column = () => new Float64Array(mesh.count);
  const transport = makeSphereFlux(mesh), mixing = sphereMixing(mesh,.035);
  const east = column(), south = column(), potential = column(), jetWind = column();
  const momentumEast = column(), momentumNorth = column();
  const air = column().fill(1), carried = column(), adjusted = column();
  const equilibrium = hasDeepAtmosphere(planet) ? column() : undefined;
  let deck = equilibrium?.slice(), nextDeck = equilibrium?.slice();
  const departure = equilibrium?.slice();
  const atlas = equilibrium && sphereAtlasMap(mesh,width,height);
  const previousAir = column().fill(1);
  const scratch = [column(),column()];
  const vortices = physical && createVortexField(physical,planet.seed,mesh.n);
  const jets = physical && zonalFlow(physical);
  const rise = column();
  if (jets && physical) for (let i=0;i<mesh.count;i++) {
    const [x,y,z] = mesh.points[i];
    const particles = equilibrium && deckPoint(x,y,z,planet.seed,jets);
    const jet = particles ?? jetAt(x,y,z,planet.seed,jets);
    rise[i] = jet.ascent;
    jetWind[i] = (1-(reference?.surfaceCoupling ?? 0))*jet.shear;
    if (particles && equilibrium && deck) deck[i] = equilibrium[i] = clamp(particles.shade);
    if (!reference) potential[i] = .15*(irradiatedTemperature(physical,x,y,z)-temperature)-.65*contrast*jet.ascent;
  }
  function solveWind(initial: boolean, tick: number, stream?: Float64Array, eddyScale = 1) {
    const curl = speed/Math.max(1,eddyScale*.5);
    for (let i=0;i<mesh.count;i++) {
      const [dx,dy] = sphereGradient(mesh,potential,i);
      const [sx,sy] = stream ? sphereGradient(mesh,stream,i) : [0,0];
      const f = -mesh.points[i][1], ax = -R*.55*dx/radius, ay = R*.55*dy/radius;
      const [u,v] = initial ? diagnosticWind(ax,ay,f,hours,drag,sound*.22)
        : advanceCloudWind(momentumEast[i],momentumNorth[i],ax,ay,f,hours,drag,windInterval*cloudStepSeconds,sound*.16);
      momentumEast[i]=u;
      momentumNorth[i]=v;
      east[i]=clamp(u+curl*sy+speed*jetWind[i],-sound*.20,sound*.20);
      south[i]=clamp(-v-curl*sx,-sound*.20,sound*.20);
    }
    if (vortices) {
      addVortexWind(mesh,vortices(tick*cloudStepSeconds),radius,east,south);
      for (let i=0;i<mesh.count;i++) {
        const scale=Math.min(1,.25*sound/Math.max(1e-12,Math.hypot(east[i],south[i])));
        east[i]*=scale;
        south[i]*=scale;
      }
    }
    updateSphereFlux(mesh,transport,east,south,radius,cloudStepSeconds);
  }
  function step() {
    carried.set(air);
    if (deck && nextDeck) nextDeck.set(deck);
    for (let e=0;e<transport.fraction.length;e++) {
      const i=transport.donor[e], j=transport.receiver[e], fraction=transport.fraction[e];
      const ratio=mesh.area[i]/mesh.area[j], mass=air[i]*fraction;
      carried[i]-=mass;
      carried[j]+=mass*ratio;
      if (deck && nextDeck) {
        const particles=deck[i]*fraction;
        nextDeck[i]-=particles;
        nextDeck[j]+=particles*ratio;
      }
    }
    mixSphereColumns(mesh,mixing,nextDeck ? [carried,nextDeck] : [carried],scratch);
    for (let i=0;i<mesh.count;i++) {
      carried[i]=Math.max(1e-8,carried[i]);
      const delta=.12*(1-carried[i]);
      adjusted[i]=carried[i]+delta;
      if (nextDeck && equilibrium && deck) {
        // Outflow removes the local mixture. Inflow supplies equilibrium
        // particles, which relax on the thermal forcing timescale.
        const mass=delta<0 ? nextDeck[i]*adjusted[i]/carried[i] : nextDeck[i]+delta*equilibrium[i];
        nextDeck[i]=mix(mass,adjusted[i]*equilibrium[i],.055);
      }
    }
    // Preserve the previous endpoint for fractional-time reconstruction.
    [deck,nextDeck]=[nextDeck,deck];
    previousAir.set(air);
    air.set(adjusted);
  }
  function write(data: Uint8Array, offset: number, blend: number) {
    if (!atlas || !deck || !nextDeck || !departure || !equilibrium) return;
    for (let i=0;i<mesh.count;i++) {
      departure[i]=mix(nextDeck[i],deck[i],blend)/mix(previousAir[i],air[i],blend)-equilibrium[i];
    }
    // Alpha stores a signed departure from the high-resolution equilibrium
    // albedo. It does not add optical depth to the visible cloud column.
    for (let i=0;i<width*height;i++) {
      let change=0;
      for (let j=4*i;j<4*i+4;j++) change+=atlas.weights[j]*departure[atlas.indices[j]];
      data[offset+4*i+3]=128+Math.round(127*clamp(change,-1,1));
    }
  }
  return {mesh,transport,mixing,east,south,potential,rise,air,carried,adjusted,solveWind,step,write};
}
