import { zonalFlow } from './zonal-flow';
import { cloudShear } from './cloud-shear';
import type { AtmosphereLayer, PlanetAppearance } from './space-scene';
import { physicalSurfacePoint, surfaceLiquidLimits, surfaceFrostLimits, surfaceIceCoverage } from './physical-terrain';
import { irradiatedTemperature, localTemperature, substances } from './planet-formation';
import { mix, noise, TAU } from './spherical-noise';
import { clamp, coupledCloudPhase, cloudCellOpacity, cloudCellReflectance, saturationMassFraction, latentHeatJkg, liftedVaporSupply, boundaryVaporAvailable } from './cloud-physics';
import { sphereGradient, sphereAtlasMap, advectMixColumns } from './cloud-sphere';
import { createAirColumn, cloudStepSeconds, windInterval, circulationResolution } from './air-column';

type Layer = Extract<AtmosphereLayer,{kind:'cloud'}>;
export { cloudStepSeconds };
const smooth=(a:number,b:number,x:number)=>{const t=clamp((x-a)/(b-a));return t*t*(3-2*t);};

// Resolved temperature/moisture fields live on a closed cubed sphere. Two
// separate length scales approximate planetary baroclinic disturbances and
// rotation-limited eddies. The flow transports and stretches condensate;
// high-frequency noise is not a source of global cloud coverage.
export type CloudReplay = { shear?: ReturnType<typeof cloudShear>; width?: number; height?: number };


export function cloudPressureOrder(layers: readonly Layer[]) {
  return layers.map((_, i) => i).sort((i,j) =>
    layers[j].physics.pressureBar - layers[i].physics.pressureBar ||
    layers[i].physics.species.localeCompare(layers[j].physics.species));
}

export function createCloudColumn(layers: readonly Layer[], seed: number, planet: PlanetAppearance,
  width: number, height: number, replay: CloudReplay[] = []) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 2 || height < 2)
    throw new RangeError('Invalid atmosphere grid');
  if (layers.some(l => !(l.physics.pressureBar > 0 && Number.isFinite(l.physics.pressureBar))))
    throw new RangeError('Invalid cloud pressure');
  // A barotropic wind advects all tracers. Compute the pressure-weighted
  // thermal anomaly before any species advances, in a stable vertical order.
  const order = cloudPressureOrder(layers);
  const total = order.reduce((sum,i) => sum + layers[i].physics.pressureBar, 0);
  const circulation = createAirColumn(planet,width,height,layers[order[0]]?.physics);
  const fields = layers.map((layer,i) => createTracer(layer, seed, planet, width, height,
    circulation, replay[i] ??= {}));
  function updateWind(initial: boolean, tick: number) {
    if (fields.length) circulation.potential.fill(0);
    for (const i of order) fields[i].addPotential(layers[i].physics.pressureBar / total);
    const bottom = fields[order[0]];
    circulation.solveWind(initial,tick,bottom?.stream,bottom?.eddyScale);
    for (const field of fields) field.updateSupply();
  }
  let age = 0;
  return {
    // Export physical initialization inputs, never the rendered opacity atlas.
    initialVolumeForcing(detailWidth=0,detailHeight=0){
      updateWind(true,0);
      return {mesh:circulation.mesh,species:fields.map(field=>field.volumeForcing()),
        detail:detailWidth>0&&detailHeight>0?fields[order[0]]?.volumeDetail(detailWidth,detailHeight):undefined};
    },
    step(tick: number) {
      if (age % windInterval === 0) updateWind(age === 0,tick);
      age++;
      circulation.step();
      for (const field of fields) field.step(tick);
    },
    write(data: Uint8Array, offset: number, blend: number, outputWidth = width, outputHeight = height) {
      if (circulationResolution(outputWidth) !== circulation.mesh.n) throw new RangeError('Output changes carrier resolution');
      const budgets = fields.map((field,i) => field.write(data,offset+i*outputWidth*outputHeight*4,blend,outputWidth,outputHeight));
      circulation.write(data,offset+(order[0] ?? 0)*outputWidth*outputHeight*4,blend,outputWidth,outputHeight);
      return budgets;
    },
    budgets: () => fields.map(field => field.massBudget()),
  };
}

export function createCloudField(layer: Layer, seed: number, planet: PlanetAppearance, width: number, height: number) {
  const column = createCloudColumn([layer],seed,planet,width,height);
  return {
    step: column.step,
    write: (data: Uint8Array, offset: number, blend: number) => column.write(data,offset,blend)[0],
    massBudget: () => column.budgets()[0],
  };
}

function createTracer(layer: Layer, seed: number, planet: PlanetAppearance, width: number, height: number,
  circulation: ReturnType<typeof createAirColumn>, replay: CloudReplay) {
  const { mesh, transport, east, south, potential, air, mixing } = circulation;
  const p=layer.physics,radius=p.radiusKm*1000,meanT=p.temperatureK,qScale=Math.max(1e-12,p.vaporMassFraction);
  const count=mesh.count;
  const R=8314.462618/Math.max(1,p.meanMolarMass),sound=Math.sqrt(1.4*R*meanT);
  const contrast=clamp(p.thermalContrastK*.21,1,meanT*.22);
  const pressureMix=p.pressureBar/(p.pressureBar+.3),omega=TAU/(3600*p.rotationHours);
  const speed=clamp(Math.sqrt(R*contrast)*.17,1,sound*.25);
  const rhines=Math.sqrt(speed*radius/Math.max(1e-12,2*omega));
  const eddyScale=clamp(radius/rhines,2,13),planetScale=clamp(eddyScale*.19,1.05,2.6);
  const drag=1/(3600*(4+30*pressureMix));
  const forcing=new Float64Array(count),terrain=new Float64Array(count),source=new Float64Array(count);
  const thermalWave=new Float64Array(count),phase=new Float64Array(count),stream=new Float64Array(count);
  const moisture=new Float64Array(count),surfaceSupply=new Float64Array(count);
  const boundaryVapor=new Float64Array(count),humidityField=new Float64Array(count),baseAscent=new Float64Array(count);
  const thermalAdvection=new Float64Array(count),windConvergence=new Float64Array(count);
  const boundaryTemperature=new Float64Array(count),ascentPotential=new Float64Array(count);
  const frontalLift=new Float64Array(count),ascentField=new Float64Array(count);
  const uplift=new Float64Array(count);
  let vapor=new Float64Array(count),nextVapor=new Float64Array(count),cloud=new Float64Array(count),nextCloud=new Float64Array(count),heat=new Float64Array(count),nextHeat=new Float64Array(count);
  const physical=planet.physical,liquidLimits=physical?surfaceLiquidLimits(physical):[],frostLimits=physical?surfaceFrostLimits(physical):undefined;
  const coupling=clamp(p.surfaceCoupling),exposed=coupling>0&&physical;
  // Axisymmetric overturning scale from thermal Rossby number.
  // Use the actual insolation contrast: at high obliquity the cold
  // equator cannot power a tropical convergence zone.
  const equatorToPole=physical?localTemperature(physical,0,0)-localTemperature(physical,1,0):contrast;
  const rossby=R*Math.abs(equatorToPole)/(omega*radius)**2;
  const cellWidth=Math.atan(Math.sqrt(5*rossby/3));
  const strength=Math.tanh(equatorToPole/Math.max(1,contrast));
  const overturning=new Float64Array(count),stormTrack=new Float64Array(count);
  const jets=physical && zonalFlow(physical);
  const deep = jets ? (1-coupling)*jets.coherence : 0;
  const scratch=Array.from({length:3},()=>new Float64Array(count));
  const s0=seed+519;
  for(let i=0;i<count;i++){
    const [x,y,z]=mesh.points[i];
    const warp=noise(x*planetScale,y*planetScale,z*planetScale,s0)-.5;
    const planetary=noise(x*planetScale+.65*warp,y*planetScale-.48*warp,z*planetScale+.3*warp,s0+31)-.5;
    const eddy=noise(x*eddyScale+.9*warp,y*eddyScale-.7*warp,z*eddyScale+.5*warp,s0+83)-.5;
    const humidityWave=noise(x*planetScale*.9+.6*warp,y*planetScale*.9-.5*warp,z*planetScale*.9+.4*warp,s0+217)-.5;
    // Distinct synoptic thermal anomalies and shorter rotating disturbances.
    // Sheared coordinates approximate the elongation of weather systems by
    // a zonal flow; the field has no preferred longitude or pole.
    const shear=.18*Math.sin(y*eddyScale*.62),cs=Math.cos(shear),sn=Math.sin(shear);
    const sx=x*cs-z*sn,sz=x*sn+z*cs;
    const synoptic=noise(sx*eddyScale*.68+.45*warp,y*eddyScale*.92,sz*eddyScale*.68-.4*warp,s0+421)-.5;
    const mesoscale=noise(sx*eddyScale*1.55,y*eddyScale*1.8,sz*eddyScale*1.55,s0+591)-.5;
    ascentPotential[i]=.78*synoptic+.22*mesoscale;
    const annual=physical?irradiatedTemperature(physical,x,y,z)-physical.meanTemperatureK:(1/3-y*y)*contrast;
    // Strong, broad warm/cold anomalies and weak mesoscale perturbations.
    forcing[i]=clamp(annual*.15+contrast*(1.05*planetary+.68*synoptic+.16*eddy),-meanT*.30,meanT*.30);
    // Rising moist air feeds a narrow, meandering convergence zone.
    // Compensating subsidence dries the wider return branch. Jets at
    // the edge of the cell stretch baroclinic eddies into long fronts.
    const latitude=Math.asin(y),horizontal=Math.sqrt(1-y*y);
    const displaced=latitude-cellWidth*horizontal*(.62*planetary+.24*eddy);
    const distance=displaced/Math.max(.035,cellWidth);
    const rise=Math.exp(-((distance/.124)**2));
    const sink=Math.exp(-(((Math.abs(distance)-.86)/.45)**2));
    overturning[i]=physical?.climate.substellar
      ? Math.tanh(annual/contrast)*(.55+.32*humidityWave)
      : strength*(rise*(.68+1.05*mesoscale+.56*humidityWave)-.12*sink);
    const coriolis=2*omega*y;
    const rotation=coriolis/Math.hypot(coriolis,drag+speed*eddyScale/radius);
    const storm=smooth(.62,1.55,Math.abs(distance))*Math.abs(rotation);
    stormTrack[i]=storm;
    stream[i]=rotation*(.12+.88*storm)*(.40*planetary+.49*synoptic+.11*eddy)
      - strength*.86*horizontal*horizontal*displaced;
    thermalWave[i]=contrast*(.12+.18*Math.abs(planetary));
    phase[i]=TAU*noise(x*1.8,y*1.8,z*1.8,seed+17);
    let reservoir=0;
    boundaryTemperature[i]=Math.max(1,p.boundaryTemperatureK+annual*.72);
    if(exposed&&physical){
      const point=physicalSurfacePoint(physical,planet.seed,x,y,z,undefined,liquidLimits);
      terrain[i]=point.heightM*coupling
        * (1-point.liquid-point.frozenLiquid);
      // The boundary layer feels the local thermal anomaly, including
      // ocean moderation and cooling over elevated terrain.
      forcing[i] += .24*coupling*(point.temperature-physical.meanTemperatureK-annual);
      boundaryTemperature[i]=point.temperature;
      const liquid=point.species===p.species?point.liquid:0;
      const local=noise(x*8,y*8,z*8,planet.seed+279);
      const frost=surfaceIceCoverage(physical,point,local,frostLimits)[p.species];
      const surfaceSat=saturationMassFraction(p.species,point.temperature,physical.pressureBar,p.meanMolarMass);
      reservoir=coupling*clamp((liquid+.35*frost)*surfaceSat/qScale,0,2);
    }
    // The lifted parcel calculation supplies an upper bound, not a globally
    // saturated cloud deck. Dry entrainment and moist reservoirs compete.
    moisture[i]=-.40*planetary+.60*humidityWave;
    if (jets && deep > 0) {
      const rise = circulation.rise[i];
      // Deep upwelling supplies moist, cooler parcels. Downwelling warms
      // and dries neighbouring belts without imposing any opacity mask.
      forcing[i] = mix(forcing[i],contrast*(.35*synoptic-.65*rise),deep);
      overturning[i] = mix(overturning[i],.04+.45*rise,deep);
      moisture[i] = mix(moisture[i],.38*rise+.24*humidityWave+.23*synoptic,deep);
      ascentPotential[i] = mix(ascentPotential[i],.42*rise+.28*synoptic+.14*eddy,deep);
      reservoir = deep * clamp(.42+.42*rise);
    }
    surfaceSupply[i]=reservoir;
    heat[i]=forcing[i];
  }
  // Synoptic ascent is not equivalent to a large, humid air mass. Thermal
  // fronts and shorter disturbances set where that air is actually lifted.
  // Use tangent gradients in the same physical mesh as transport.
  const areaSum=mesh.area.reduce((a,b)=>a+b,0);
  const statistics=(field:Float64Array)=>{
    const mean=field.reduce((sum,v,i)=>sum+v*mesh.area[i],0)/areaSum;
    const sigma=Math.sqrt(field.reduce((sum,v,i)=>sum+(v-mean)**2*mesh.area[i],0)/areaSum);
    return {mean,sigma:Math.max(.025,sigma)};
  };
  for(let i=0;i<count;i++){
    const [dx,dy]=sphereGradient(mesh,forcing,i);
    frontalLift[i]=Math.hypot(dx,dy)/Math.max(1,eddyScale*contrast);
  }
  const humidityStats=statistics(moisture),ascentStats=statistics(ascentPotential);
  const frontStats=statistics(frontalLift);
  for(let i=0;i<count;i++){
    const humid=(moisture[i]-humidityStats.mean)/humidityStats.sigma;
    const wave=(ascentPotential[i]-ascentStats.mean)/ascentStats.sigma;
    const front=(frontalLift[i]-frontStats.mean)/frontStats.sigma;
    const humidity=clamp(.36+.44*smooth(-1.1,1.0,humid)+.14*surfaceSupply[i]);
    // Lift is concentrated in parts of the synoptic disturbance and along
    // thermal gradients, rather than every cell of a humid hemisphere.
    const lift=clamp((.57+.43*stormTrack[i])*smooth(-.14,1.4,.22*wave+.98*front)
      +overturning[i]+.23*stormTrack[i]);
    baseAscent[i]=lift;ascentField[i]=lift;
    humidityField[i]=humidity;
    const available=boundaryVaporAvailable(p.species,boundaryTemperature[i],p.boundaryPressureBar,
      p.meanMolarMass,qScale,surfaceSupply[i]/2)/qScale;
    boundaryVapor[i]=available;
    const referenceSat=saturationMassFraction(p.species,meanT+forcing[i],p.pressureBar,p.meanMolarMass)/qScale;
    const plume=lift*humidity*clamp(.72+.14*surfaceSupply[i]);
    source[i]=liftedVaporSupply(referenceSat,available,plume);
    vapor[i]=source[i];
  }
  function addPotential(weight: number) {
    for(let i=0;i<count;i++)potential[i]+=weight*(.82*forcing[i]+.18*heat[i]/Math.max(.2,air[i]));
  }
  function updateSupply() {
    for(let i=0;i<count;i++){
      const [tx,ty]=sphereGradient(mesh,forcing,i);
      // Warm-air advection across a thermal gradient is a proxy for
      // isentropic ascent. A stationary humidity mask cannot represent this.
      thermalAdvection[i]=-(east[i]*tx+south[i]*ty)/radius;
      const [hx,hy]=sphereGradient(mesh,terrain,i);
      uplift[i]=clamp((east[i]*hx+south[i]*hy)/radius*cloudStepSeconds*p.gravity/p.heatCapacity,-meanT*.025,meanT*.025);
      windConvergence[i]=Math.max(0,transport.received[i]-1);
      const warmAdvection=clamp(thermalAdvection[i]*18000/Math.max(1,contrast),-1,1);
      // Local moisture supply follows a moving, converging air column. A
      // broad seeded lifting field is just background forcing; front-relative
      // advection and confluence provide the narrower evolving features.
      const orographic=clamp(uplift[i]/Math.max(.05,contrast*.012),-1,1);
      const dynamic=.28*smooth(0,.35,warmAdvection)+.43*smooth(.002,.055,windConvergence[i]);
      // Evaporation into unsaturated marine air sustains weak shallow
      // convection between fronts, limited by the boundary reservoir.
      const evaporation=.10*surfaceSupply[i]*(1-humidityField[i]);
      const lift=clamp(baseAscent[i]*.62+dynamic*(.68+.32*stormTrack[i])+evaporation
        +.26*overturning[i]+.24*orographic);
      ascentField[i]=lift;
      const referenceSat=saturationMassFraction(p.species,meanT+forcing[i],p.pressureBar,p.meanMolarMass)/qScale;
      const plume=lift*humidityField[i]*clamp(.72+.14*surfaceSupply[i]);
      source[i]=liftedVaporSupply(referenceSat,boundaryVapor[i],plume);
    }
  }

  const minT=Math.max(1,meanT*.45),maxT=meanT*1.55,table=new Float64Array(512);
  for(let i=0;i<table.length;i++)table[i]=saturationMassFraction(p.species,mix(minT,maxT,i/(table.length-1)),p.pressureBar,p.meanMolarMass)/qScale;
  const sat=(temperature:number)=>{const a=clamp((temperature-minT)/(maxT-minT))*(table.length-1),i=Math.floor(a);return mix(table[i],table[Math.min(i+1,table.length-1)],a-i);};
  const phaseRate=1-Math.exp(-cloudStepSeconds/1500);
  // Terminal settling plus parameterized conversion into precipitation.
  // The latter is an explicit sink, not unexplained loss of tracer mass.
  const sedimentation=p.settlingMps/Math.max(1,(layer.thickness??.012)*radius);
  const fallout=clamp(1-Math.exp(-cloudStepSeconds*(sedimentation+1/45000)),0,.5);
  const freezing=substances[p.species].triple,solidLatent=latentHeatJkg(p.species,freezing-1)*qScale/p.heatCapacity,liquidLatent=latentHeatJkg(p.species,freezing+1)*qScale/p.heatCapacity;
  const opticalScale=Math.max(.05,p.opticalDepth)/Math.max(.025,p.condensedMassFraction/qScale);
  const opacity=Math.max(1e-5,layer.opacity),subgridScale=.055+.14*p.condensedMassFraction/qScale;
  const initialMass=vapor.reduce((sum,value,i)=>sum+value*mesh.area[i],0);
  let suppliedMass=0,precipitatedMass=0;
  const amountField=new Float64Array(count),top=new Float32Array(count);
  // Sub-resolution extinction variation is a rendering closure for turbulent
  // condensation, not additional simulated mass. Sample on the sphere so
  // it has no longitude seams or polar stretching. Store it once per window.
  const fresh = clamp(fallout*4,.08,.65);
  function createReconstruction(width: number, height: number) {
    const textureCount=width*height;
    const atlas=sphereAtlasMap(mesh,width,height);
    if (!replay.shear || replay.width!==width || replay.height!==height) {
      replay.shear=cloudShear(mesh,stream,width,height,speed*.87,radius,1/(sedimentation+1/45000),eddyScale,seed,deep);
      replay.width=width;replay.height=height;
    }
    const shear=replay.shear;
    const textureArea=new Float64Array(textureCount),textureWeights=new Float64Array(textureCount);
    const localMass=new Float64Array(count),localWeightedMass=new Float64Array(count);
    for(let row=0;row<height;row++){
      const r=Math.sin(Math.PI*row/(height-1));
      for(let col=0;col<width;col++){
        const i=row*width+col;
        textureArea[i]=r;
        for(let k=0;k<4;k++){
          const j=4*i+k;
          localMass[atlas.indices[j]]+=atlas.weights[j]*r;
        }
      }
    }
    return {width,height,textureCount,atlas,shear,textureArea,textureWeights,localMass,localWeightedMass};
  }
  let reconstruction: ReturnType<typeof createReconstruction> | undefined;
  let lastTick=0;
  return {
    addPotential, stream, eddyScale, updateSupply,
    volumeDetail(width:number,height:number){
      // Export the same rotational/sheared density anomaly used by the
      // weather reconstruction, before any opacity or reflectance mapping.
      const shear=cloudShear(mesh,stream,width,height,speed*.87,radius,1/(sedimentation+1/45000),eddyScale,seed,deep);
      const sourceDirections=new Float32Array(width*height*3);
      for(let i=0;i<width*height;i++){
        let x=0,y=0,z=0;
        for(let j=0;j<4;j++){
          const p=mesh.points[shear.indices[4*i+j]],w=shear.weights[4*i+j];
          x+=p[0]*w;y+=p[1]*w;z+=p[2]*w;
        }
        const inv=1/Math.max(1e-12,Math.hypot(x,y,z));
        sourceDirections.set([x*inv,y*inv,z*inv],3*i);
      }
      return {anomaly:shear.fineA,sourceDirections};
    },
    volumeForcing(){
      return {species:p.species,
        activity:Float64Array.from(ascentField,(lift,i)=>clamp(lift*humidityField[i]*clamp(.72+.14*surfaceSupply[i]))),
        boundaryVapor:Float64Array.from(boundaryVapor,x=>x*qScale)};
    },
    massBudget(){const airborne=vapor.reduce((sum,v,i)=>sum+(v+cloud[i])*mesh.area[i],0);return {initialMass,suppliedMass,precipitatedMass,airborne,residual:initialMass+suppliedMass-precipitatedMass-airborne};},
    step(tick:number){
      lastTick=tick;
      advectMixColumns(mesh,mixing,transport,[vapor,cloud,heat],[nextVapor,nextCloud,nextHeat],scratch);
      for(let i=0;i<count;i++){
        const carried=circulation.carried[i], adjusted=circulation.adjusted[i], delta=adjusted-carried;
        const vaporBefore=nextVapor[i],cloudBefore=nextCloud[i];
        let v=Math.max(0,vaporBefore),cl=Math.max(0,cloudBefore),h=nextHeat[i];
        if(delta<0){const ratio=adjusted/carried;v*=ratio;cl*=ratio;h*=ratio;}
        else{v+=delta*source[i]*.75;h+=delta*forcing[i];}
        const convergence=clamp(transport.received[i]-1,-.15,.15);
        const disturbance=thermalWave[i]*Math.sin(tick*.026+phase[i]);
        const liftCooling=contrast*.065*(ascentField[i]-.35);
        const temperature=clamp(mix(h/adjusted,forcing[i]+disturbance,.055)-uplift[i]-liftCooling-meanT*.018*convergence,-meanT*.40,meanT*.40);
        const mixed=mix(v/adjusted,source[i],.025);
        const absolute=meanT+temperature,latent=absolute<freezing?solidLatent:liquidLatent;
        const result=coupledCloudPhase(mixed,cl/adjusted,absolute,sat,latent,phaseRate,fallout);
        suppliedMass+=(mixed*adjusted+cl-vaporBefore-cloudBefore)*mesh.area[i];
        precipitatedMass+=result.precipitation*adjusted*mesh.area[i];
        nextVapor[i]=result.vapor*adjusted;nextCloud[i]=result.condensed*adjusted;
        nextHeat[i]=clamp(result.temperature-meanT,-meanT*.40,meanT*.40)*adjusted;
      }
      [vapor,nextVapor]=[nextVapor,vapor];[cloud,nextCloud]=[nextCloud,cloud];[heat,nextHeat]=[nextHeat,heat];
    },
    write(data:Uint8Array,offset:number,blend:number,outputWidth=width,outputHeight=height){
      if (!reconstruction || reconstruction.width!==outputWidth || reconstruction.height!==outputHeight)
        reconstruction=createReconstruction(outputWidth,outputHeight);
      const {textureCount,atlas,shear,textureArea,textureWeights,localMass,localWeightedMass}=reconstruction;
      const {fineA,fineB}=shear;
      let before=0,after=0;
      for(let i=0;i<count;i++){
        const amount=Math.max(0,mix(nextCloud[i],cloud[i],blend));
        before+=amount*localMass[i];
        amountField[i]=amount;
        top[i]=clamp(.12+.48*(1-Math.exp(-amount*2.6))+.28*ascentField[i]+.12*Math.max(0,uplift[i])/Math.max(1,meanT*.025));
      }
      // Orthogonal weights keep subpixel variance stable throughout replay.
      const angle=(lastTick-1+blend)*.018;
      const cos=Math.cos(angle),sin=Math.sin(angle);
      // Redistribute extinction at display resolution without changing the
      // area-weighted condensate contributed by each mesh cell.
      // This avoids globally brightening clouds simply by exponentiating noise.
      localWeightedMass.fill(0);
      for(let i=0;i<textureCount;i++){
        const factor=Math.exp(cos*fineA[i]+sin*fineB[i]);
        textureWeights[i]=factor;
        for(let k=0;k<4;k++){
          const j=4*i+k,a=shear.indices[j],weight=shear.weights[j]*textureArea[i];
          localWeightedMass[a]+=(1-fresh)*weight*factor;
          localWeightedMass[atlas.indices[j]]+=fresh*atlas.weights[j]*textureArea[i]*factor;
        }
      }
      for(let i=0;i<count;i++){
        if(localWeightedMass[i]>0)amountField[i]*=localMass[i]/localWeightedMass[i];
      }
      for(let i=0;i<textureCount;i++){
        let amount=0,h=0;
        for(let k=0;k<4;k++){
          const j=4*i+k,w=shear.weights[j],a=shear.indices[j];
          const b=atlas.indices[j],near=fresh*atlas.weights[j];
          amount+=(1-fresh)*w*amountField[a]+near*amountField[b];
          h+=(1-fresh)*w*top[a]+near*top[b];
        }
        // Reconstruct condensate BEFORE evaluating nonlinear extinction.
        // Unresolved turbulence varies local column thickness; the closure
        // cannot create clouds where the resolved condensate is zero.
        const anomaly=cos*fineA[i]+sin*fineB[i];
        after+=amount*textureWeights[i]*textureArea[i];
        const condensate=amount*textureWeights[i];
        const coverage=clamp(cloudCellOpacity(condensate,opticalScale,subgridScale)/opacity);
        // Store premultiplied reflectance so filtering across the edge of
        // a bright cloud preserves its color and only reduces coverage.
        const reflected=cloudCellReflectance(condensate,opticalScale,subgridScale);
        data[offset+4*i]=Math.round(255*coverage);
        data[offset+4*i+1]=Math.round(255*clamp(h+.12*anomaly*clamp(amount*5)));
        data[offset+4*i+2]=Math.round(255*Math.min(coverage,reflected/opacity));
        data[offset+4*i+3]=128;
      }
      return {before,after};
    },
  };
}
