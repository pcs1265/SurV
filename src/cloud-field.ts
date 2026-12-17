import type { AtmosphereLayer, PlanetAppearance } from './space-scene';
import { physicalSurfacePoint, surfaceLiquidLimits, surfaceFrostLimits } from './physical-terrain';
import { condensedSupply, localTemperature, substances } from './planet-formation';
import { mix, noise, TAU } from './spherical-noise';
import { clamp, coupledCloudPhase, diagnosticWind, advanceCloudWind, cloudCellOpacity, saturationMassFraction, latentHeatJkg, liftedVaporSupply, boundaryVaporAvailable } from './cloud-physics';
import { transportCloudFields } from './cloud-transport';
import { cloudSphere, sphereGradient, makeSphereFlux, updateSphereFlux, sphereAtlasMap, sphereMixing, mixSphereColumns } from './cloud-sphere';

type Layer = Extract<AtmosphereLayer,{kind:'cloud'}>;
export const cloudStepSeconds=1125;
const smooth=(a:number,b:number,x:number)=>{const t=clamp((x-a)/(b-a));return t*t*(3-2*t);};

// Resolved temperature/moisture fields live on a closed cubed sphere. Two
// separate length scales approximate planetary baroclinic disturbances and
// rotation-limited eddies. The flow transports and stretches condensate;
// high-frequency noise is not a source of global cloud coverage.
export function createCloudField(layer:Layer,seed:number,planet:PlanetAppearance,width:number,height:number){
  const p=layer.physics,radius=p.radiusKm*1000,meanT=p.temperatureK,qScale=Math.max(1e-12,p.vaporMassFraction);
  const mesh=cloudSphere(Math.max(4,Math.min(40,Math.round(width/6/2)*2))),count=mesh.count;
  const atlas=sphereAtlasMap(mesh,width,height);
  const R=8314.462618/Math.max(1,p.meanMolarMass),sound=Math.sqrt(1.4*R*meanT);
  const contrast=clamp(p.thermalContrastK*.21,1,meanT*.22);
  const pressureMix=p.pressureBar/(p.pressureBar+.3),omega=TAU/(3600*p.rotationHours);
  const speed=clamp(Math.sqrt(R*contrast)*.17,1,sound*.25);
  const rhines=Math.sqrt(speed*radius/Math.max(1e-12,2*omega));
  const eddyScale=clamp(radius/rhines,2,13),planetScale=clamp(eddyScale*.19,1.05,2.6);
  const drag=1/(3600*(4+30*pressureMix));
  const forcing=new Float64Array(count),terrain=new Float64Array(count),source=new Float64Array(count);
  const thermalWave=new Float64Array(count),phase=new Float64Array(count),stream=new Float64Array(count),potential=new Float64Array(count);
  const moisture=new Float64Array(count),surfaceSupply=new Float64Array(count);
  const boundaryVapor=new Float64Array(count),humidityField=new Float64Array(count),baseAscent=new Float64Array(count);
  const thermalAdvection=new Float64Array(count),windConvergence=new Float64Array(count);
  const boundaryTemperature=new Float64Array(count),ascentPotential=new Float64Array(count);
  const eddyField=new Float64Array(count),frontalLift=new Float64Array(count),ascentField=new Float64Array(count);
  const east=new Float64Array(count),south=new Float64Array(count),uplift=new Float64Array(count);
  const momentumEast=new Float64Array(count),momentumSouth=new Float64Array(count);
  let air=new Float64Array(count).fill(1),nextAir=new Float64Array(count);
  const scratch=Array.from({length:4},()=>new Float64Array(count));
  const mixing=sphereMixing(mesh,.075);
  let vapor=new Float64Array(count),nextVapor=new Float64Array(count),cloud=new Float64Array(count),nextCloud=new Float64Array(count),heat=new Float64Array(count),nextHeat=new Float64Array(count);
  const physical=planet.physical,liquidLimits=physical?surfaceLiquidLimits(physical):[],frostLimits=physical?surfaceFrostLimits(physical):undefined;
  const coupling=clamp(p.surfaceCoupling),exposed=coupling>0&&physical;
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
    const shear=.65*Math.sin(y*3.1),cs=Math.cos(shear),sn=Math.sin(shear);
    const sx=x*cs-z*sn,sz=x*sn+z*cs;
    const synoptic=noise(sx*eddyScale*.68+.45*warp,y*eddyScale*.92,sz*eddyScale*.68-.4*warp,s0+421)-.5;
    const mesoscale=noise(sx*eddyScale*1.55,y*eddyScale*1.8,sz*eddyScale*1.55,s0+591)-.5;
    eddyField[i]=synoptic;
    ascentPotential[i]=.78*synoptic+.22*mesoscale;
    const annual=physical?localTemperature(physical,y,0)-physical.meanTemperatureK:(1/3-y*y)*contrast;
    // Strong, broad warm/cold anomalies and weak mesoscale perturbations.
    forcing[i]=clamp(annual*.15+contrast*(1.05*planetary+.68*synoptic+.16*eddy),-meanT*.30,meanT*.30);
    stream[i]=.42*planetary+.48*synoptic+.10*eddy;
    thermalWave[i]=contrast*(.12+.18*Math.abs(planetary));
    phase[i]=TAU*noise(x*1.8,y*1.8,z*1.8,seed+17);
    let reservoir=0;
    boundaryTemperature[i]=Math.max(1,p.boundaryTemperatureK+annual*.72);
    if(exposed&&physical){
      const point=physicalSurfacePoint(physical,planet.seed,x,y,z,undefined,liquidLimits);
      terrain[i]=Math.max(0,point.elevation)*5000*physical.reliefScale*coupling;
      boundaryTemperature[i]=point.temperature;
      const liquid=point.species===p.species?point.liquid:0;
      const frost=point.temperature<(frostLimits?.[p.species]??0)?condensedSupply(physical,p.species):0;
      const surfaceSat=saturationMassFraction(p.species,point.temperature,physical.pressureBar,p.meanMolarMass);
      reservoir=coupling*clamp((liquid+.35*frost)*surfaceSat/qScale,0,2);
    }
    // The lifted parcel calculation supplies an upper bound, not a globally
    // saturated cloud deck. Dry entrainment and moist reservoirs compete.
    moisture[i]=-.40*planetary+.60*humidityWave;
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
    const [dx,dy]=sphereGradient(mesh,eddyField,i);
    frontalLift[i]=Math.hypot(dx,dy)/Math.max(1,eddyScale);
  }
  const humidityStats=statistics(moisture),ascentStats=statistics(ascentPotential);
  const frontStats=statistics(frontalLift);
  for(let i=0;i<count;i++){
    const humid=(moisture[i]-humidityStats.mean)/humidityStats.sigma;
    const wave=(ascentPotential[i]-ascentStats.mean)/ascentStats.sigma;
    const front=(frontalLift[i]-frontStats.mean)/frontStats.sigma;
    const humidity=.45+.55*smooth(-1.1,1.0,humid);
    // Lift is concentrated in parts of the synoptic disturbance and along
    // thermal gradients, rather than every cell of a humid hemisphere.
    const lift=smooth(-.20,1.25,.68*wave+.60*front);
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
  const windInterval=4,transport=makeSphereFlux(mesh);
  function evolveWind(initial:boolean){
    for(let i=0;i<count;i++)potential[i]=.82*forcing[i]+.18*heat[i]/Math.max(.2,air[i]);
    for(let i=0;i<count;i++){
      const [dx,dy]=sphereGradient(mesh,potential,i),[sx,sy]=sphereGradient(mesh,stream,i);
      const y=mesh.points[i][1],f=-y;
      const ax=-R*.55*dx/radius,ay=R*.55*dy/radius;
      const [u,v]=initial?diagnosticWind(ax,ay,f,p.rotationHours,drag,sound*.22):
        advanceCloudWind(momentumEast[i],-momentumSouth[i],ax,ay,f,p.rotationHours,drag,windInterval*cloudStepSeconds,sound*.16);
      momentumEast[i]=u;momentumSouth[i]=-v;
      // A weak rotational (non-divergent in the continuum) component
      // approximates unresolved pressure eddies. Continuous in latitude;
      // its scale follows Rhines length, not a preselected storm mask.
      const curl=speed*1.0/Math.max(1,eddyScale*.5);
      east[i]=clamp(u+curl*sy,-sound*.20,sound*.20);
      south[i]=clamp(-v-curl*sx,-sound*.20,sound*.20);
      const [tx,ty]=sphereGradient(mesh,forcing,i);
      // Warm-air advection across a thermal gradient is a proxy for
      // isentropic ascent. A stationary humidity mask cannot represent this.
      thermalAdvection[i]=-(east[i]*tx+south[i]*ty)/radius;
      const [hx,hy]=sphereGradient(mesh,terrain,i);
      uplift[i]=clamp((east[i]*hx+south[i]*hy)/radius*cloudStepSeconds*p.gravity/p.heatCapacity,-meanT*.025,meanT*.025);
    }
    updateSphereFlux(mesh,transport,east,south,radius,cloudStepSeconds);
    for(let i=0;i<count;i++){
      windConvergence[i]=Math.max(0,transport.received[i]-1);
      const warmAdvection=clamp(thermalAdvection[i]*18000/Math.max(1,contrast),-1,1);
      // Local moisture supply follows a moving, converging air column. A
      // broad seeded lifting field is just background forcing; front-relative
      // advection and confluence provide the narrower evolving features.
      const lift=clamp(baseAscent[i]*.64+.32*smooth(-.08,.35,warmAdvection)+.26*smooth(.005,.10,windConvergence[i]));
      ascentField[i]=lift;
      const referenceSat=saturationMassFraction(p.species,meanT+forcing[i],p.pressureBar,p.meanMolarMass)/qScale;
      const plume=lift*humidityField[i]*clamp(.72+.14*surfaceSupply[i]);
      source[i]=liftedVaporSupply(referenceSat,boundaryVapor[i],plume);
    }
  }
  evolveWind(true);
  let windAge=0;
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
  const amountField=new Float32Array(count),top=new Float32Array(count);
  // Sub-resolution extinction variation is a rendering closure for turbulent
  // condensation, not additional simulated mass. Sample on the sphere so
  // it has no longitude seams or polar stretching. Store it once per window.
  const textureCount=width*height, fineA=new Float32Array(textureCount), fineB=new Float32Array(textureCount);
  const textureArea=new Float32Array(textureCount),textureWeights=new Float32Array(textureCount);
  const localMass=new Float64Array(count),localWeightedMass=new Float64Array(count);
  for(let row=0;row<height;row++){
    const lat=(row/(height-1)-.5)*Math.PI,y=Math.sin(lat),r=row===0||row===height-1?0:Math.cos(lat);
    for(let col=0;col<width;col++){
      const angle=TAU*col/width,x=r*Math.cos(angle),z=r*Math.sin(angle),i=row*width+col;
      // Stretch unresolved extinction fluctuations in the local wind
      // direction. The global Cartesian input remains regular at the poles.
      let wx=0,wy=0,wz=0;
      for(let k=0;k<4;k++){
        const a=atlas.indices[4*i+k],w=atlas.weights[4*i+k],e=mesh.east[a],s=mesh.south[a];
        wx+=w*(e[0]*east[a]+s[0]*south[a]);wy+=w*(e[1]*east[a]+s[1]*south[a]);wz+=w*(e[2]*east[a]+s[2]*south[a]);
      }
      const windSpeed=Math.hypot(wx,wy,wz),inv=1/Math.max(1,windSpeed);
      wx*=inv;wy*=inv;wz*=inv;
      // A smooth flow-dependent displacement introduces elongated cloud
      // filaments without prescribing their location or drawing a cyclone.
      const warp=noise(x*12,y*12,z*12,seed+943)-.5;
      const stretch=.17*clamp(windSpeed/35)*warp;
      const u=x+wx*stretch,v=y+wy*stretch,q=z+wz*stretch;
      const a=noise(u*25+1.9*warp,v*25-.7*warp,q*25+1.3*warp,seed+967)-.5;
      const b=noise(u*64+2*a,v*64+a,q*64-2*a,seed+991)-.5;
      fineA[i]=4.8*a+1.25*b;
      fineB[i]=4.8*(noise(u*25-1.3*warp,v*25+.8*warp,q*25-.8*warp,seed+1013)-.5)+1.25*b;
      textureArea[i]=r;
    }
  }
  let lastTick=0;
  return {
    massBudget(){const airborne=vapor.reduce((sum,v,i)=>sum+(v+cloud[i])*mesh.area[i],0);return {initialMass,suppliedMass,precipitatedMass,airborne,residual:initialMass+suppliedMass-precipitatedMass-airborne};},
    step(tick:number){
      lastTick=tick;
      if(++windAge>=windInterval){evolveWind(false);windAge=0;}
      transportCloudFields(transport,vapor,cloud,heat,nextVapor,nextCloud,nextHeat);
      // Transport the carrier column with exactly the same fluxes. Without
      // this, mass convergence was incorrectly treated as increased vapor
      // mixing ratio, making grid-scale white filaments even in uniform air.
      nextAir.set(air);
      for(let e=0;e<transport.fraction.length;e++){
        const i=transport.donor[e],j=transport.receiver[e],m=air[i]*transport.fraction[e];
        nextAir[i]-=m;nextAir[j]+=m*mesh.area[i]/mesh.area[j];
      }
      mixSphereColumns(mesh,mixing,[nextAir,nextVapor,nextCloud,nextHeat],scratch);
      for(let i=0;i<count;i++){
        const carried=Math.max(1e-8,nextAir[i]);
        // Exchange air vertically with the reference column. Removal carries
        // the local tracer composition, inflow carries unsaturated reference air.
        const adjusted=carried+.12*(1-carried),delta=adjusted-carried;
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
        nextAir[i]=adjusted;
      }
      [air,nextAir]=[nextAir,air];
      [vapor,nextVapor]=[nextVapor,vapor];[cloud,nextCloud]=[nextCloud,cloud];[heat,nextHeat]=[nextHeat,heat];
    },
    write(data:Uint8Array,offset:number,blend:number){
      for(let i=0;i<count;i++){
        const amount=Math.max(0,mix(nextCloud[i],cloud[i],blend));
        amountField[i]=amount;
        top[i]=clamp(.12+.48*(1-Math.exp(-amount*2.6))+.28*ascentField[i]+.12*Math.max(0,uplift[i])/Math.max(1,meanT*.025));
      }
      const texturePhase=.5+.5*Math.sin((lastTick-1+blend)*.018);
      // Redistribute extinction at display resolution without changing the
      // area-weighted condensate in each dominant coarse-cell footprint.
      // This avoids globally brightening clouds simply by exponentiating noise.
      localMass.fill(0);localWeightedMass.fill(0);
      for(let i=0;i<textureCount;i++){
        let amount=0,owner=atlas.indices[4*i],best=-1;
        for(let k=0;k<4;k++){const j=4*i+k,w=atlas.weights[j],a=atlas.indices[j];amount+=w*amountField[a];if(w>best){best=w;owner=a;}}
        const factor=Math.exp(mix(fineA[i],fineB[i],texturePhase));
        textureWeights[i]=factor;
        const mass=amount*textureArea[i];localMass[owner]+=mass;localWeightedMass[owner]+=mass*factor;
      }
      for(let i=0;i<textureCount;i++){
        let amount=0,h=0,owner=atlas.indices[4*i],best=-1;for(let k=0;k<4;k++){const j=4*i+k,w=atlas.weights[j],a=atlas.indices[j];amount+=w*amountField[a];h+=w*top[a];if(w>best){best=w;owner=a;}}
        // Reconstruct condensate BEFORE evaluating nonlinear extinction.
        // Unresolved turbulence varies local column thickness; the closure
        // cannot create clouds where the resolved condensate is zero.
        const anomaly=mix(fineA[i],fineB[i],texturePhase);
        const normalization=localWeightedMass[owner]>1e-12?localMass[owner]/localWeightedMass[owner]:1;
        const d=cloudCellOpacity(amount*textureWeights[i]*normalization,opticalScale,subgridScale)/opacity;
        data[offset+4*i]=Math.round(255*clamp(d));data[offset+4*i+1]=Math.round(255*clamp(h+.12*anomaly*clamp(amount*5)));data[offset+4*i+2]=0;data[offset+4*i+3]=0;
      }
    },
  };
}
