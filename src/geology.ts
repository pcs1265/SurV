import { surfaceGrid, surfaceNeighborhood } from './surface-grid';
import { surfaceState, erupt, relaxSlopes, volume } from './surface-transport';
import { hash, mix, noise, TAU } from './spherical-noise';

export const reliefRange = .055; // Encoded height range as a fraction of radius.

export interface GeologyInputs {
  radiusKm: number;
  gravity: number;
  iceFraction: number;
  activity: number;
  pressureBar: number;
  reliefScale: number;
  ageYears?: number;
  ironFraction?: number;
  internalK?: number;
  exposure?: number; // Relative duration of bombardment, independent of display time.
}

const unit = (x: number) => Math.max(0, Math.min(1, x));
function smooth(x: number) {
  const t = unit(x);
  return t * t * (3 - 2 * t);
}

// Radial finite volumes. Each annulus has area proportional to 2i+1.
// Slumped wall material fills the floor and the outer apron. Update all
// interfaces from the same state so the result has no inward/outward bias.
export function relaxProfile(h: Float64Array, spacingKm: number, repose: number, steps: number) {
  if (!(spacingKm > 0 && repose >= 0 && Number.isInteger(steps) && steps >= 0))
    throw new RangeError('Invalid slope transport parameters');
  const delta = new Float64Array(h.length);
  for (let step = 0; step < steps; step++) {
    delta.fill(0);
    for (let i = 1; i < h.length; i++) {
      const drop = h[i - 1] - h[i];
      const flux = .2 * (2*i - 1) * Math.sign(drop) * Math.max(0, Math.abs(drop) - spacingKm * repose);
      delta[i - 1] -= flux / (2*i - 1);
      delta[i] += flux / (2*i + 1);
    }
    for (let i = 0; i < h.length; i++) h[i] += delta[i];
  }
  return h;
}

const bins = 48;
function impactProfile(radius: number, gravity: number, ice: number, age: number, limit: number) {
  const complex = smooth((radius * gravity - 5) / 24);
  const basin = smooth((radius * gravity - 90) / 240);
  const depth = Math.min(limit, radius * .32 / Math.sqrt(1 + radius * gravity / 15));
  const h = Float64Array.from({ length: 2*bins + 1 }, (_, i) => {
    const r = i / bins;
    const floor = mix(Math.max(0, 1-r*r), smooth((1-r)/.48), complex);
    const peak = complex * (1-basin) * .48 * smooth(1-r/.23);
    const rings = basin * (.32 * smooth(1-Math.abs(r-.46)/.11) + .16 * smooth(1-Math.abs(r-1.34)/.12));
    const rim = .29 * smooth(1-Math.abs(r-1)/.17);
    return depth * (rim + rings + peak - floor);
  });
  return relaxProfile(h, radius / bins, (.55 - .39*age) * (1-.6*ice), 5 + Math.round(40*age));
}

interface Impact {
  x:number; y:number; z:number; radius:number; age:number;
  profile:Float64Array;
}

const cell = (v: number) => Math.floor(10*v);
const key = (x: number, y: number, z: number) => (x*64 + y)*64 + z;
let sharedGrid: ReturnType<typeof surfaceGrid> | undefined;

// Work against strength plus gravitational potential. The coupled
// fraction absorbs heating, fragmentation and escaping ejecta.
export function excavationRadius(energyJ:number, density:number, gravity:number, strengthPa:number) {
  if (![energyJ,density,gravity,strengthPa].every(Number.isFinite) || energyJ<0 || density<=0 || gravity<=0 || strengthPa<0)
    throw new RangeError('Invalid excavation parameters');
  let lo=0, hi=Math.sqrt(Math.sqrt(.08*energyJ/(density*gravity)));
  for (let i=0;i<24;i++) {
    const r=(lo+hi)/2;
    if (r**3*(strengthPa+density*gravity*r)>.08*energyJ) hi=r;
    else lo=r;
  }
  return (lo+hi)/2;
}

export function simulateGeology(seed: number, inputs: GeologyInputs,
  bedrock: (x: number, y: number, z: number) => number) {
  const {radiusKm,gravity,iceFraction,pressureBar,activity,reliefScale,exposure=1,
    ageYears=4.5e9,ironFraction=.3,internalK=8+15*activity}=inputs;
  if (![seed,radiusKm,gravity,iceFraction,pressureBar,activity,reliefScale,exposure,ageYears,ironFraction,internalK].every(Number.isFinite)
    || radiusKm<=0 || gravity<=0 || reliefScale<=0 || pressureBar<0 || exposure<0 || ageYears<0 || internalK<0
    || activity!==unit(activity) || ironFraction!==unit(ironFraction) || iceFraction!==unit(iceFraction))
    throw new RangeError('Invalid geology inputs');
  const scaleKm=Math.min(13*reliefScale,.032*radiusKm), radiusM=1000*radiusKm;
  const grid=sharedGrid ??= surfaceGrid();
  const {n,x,y,z,field,locate}=grid;
  const s=surfaceState(grid,radiusM,gravity,iceFraction);
  const {rock,soil,area,basalt}=s;
  const reference=field();
  for (let i=0;i<n;i++) {
    reference[i]=rock[i]=bedrock(x[i],y[i],z[i])*scaleKm*1000;
    if (!Number.isFinite(rock[i])) throw new RangeError('Invalid bedrock');
  }
  const initial=volume(s);
  const cells=new Map<number,Impact[]>();
  const duration=ageYears/4.5e9;
  const count=Math.round(680*Math.min(3,exposure*Math.sqrt(duration))*(1-.58*activity));
  const eruptions=Math.round(22*activity*(1-iceFraction)*Math.min(2,duration));
  const changes=field(), touched=new Uint16Array(n);
  let supplied=0,excavated=0,transported=0;
  function impact(event:Impact) {
    const reach=event.radius*2.15;
    for (let a=cell(event.x-reach);a<=cell(event.x+reach);a++)
      for (let b=cell(event.y-reach);b<=cell(event.y+reach);b++)
        for (let c=cell(event.z-reach);c<=cell(event.z+reach);c++) {
          const id=key(a,b,c);
          let list=cells.get(id);
          if (!list) cells.set(id,list=[]);
          list.push(event);
        }
    // Keep small profiles analytical. Only exchange resolved volumes.
    if (event.radius<Math.sqrt(4*Math.PI/n)) return;
    let removed=0, apron=0, length=0;
    for (const i of surfaceNeighborhood(grid,event.x,event.y,event.z,reach)) {
      const d2=(x[i]-event.x)**2+(y[i]-event.y)**2+(z[i]-event.z)**2;
      const d=Math.sqrt(d2)/event.radius*(1+.1*(noise(4*x[i]/event.radius,4*y[i]/event.radius,4*z[i]/event.radius,seed+947)-.5));
      if (d>=2) continue;
      const h=1000*profileAt(event,d);
      changes[i]=h;
      touched[length++]=i;
      if (h<0) removed-=h*area[i];
      else apron+=h*area[i];
    }
    if (!apron || !removed) return;
    // Bound the amplification of a poorly sampled rim. Reduce excavation
    // if the resolved receiving area cannot hold the full ejecta blanket.
    const amount=Math.min(removed,2*apron);
    excavated+=amount;
    for (let j=0;j<length;j++) {
      const i=touched[j], h=changes[i];
      reference[i]+=h;
      const depth=h*amount/(h<0 ? removed : apron);
      const loose=soil[i]+depth;
      rock[i]+=Math.min(0,loose);
      soil[i]=Math.max(0,loose);
      basalt[i]*=Math.exp(-Math.abs(depth)/20);
    }
  }

  const epochs=8;
  let cursor=0;
  for (let epoch=1;epoch<=epochs && ageYears>0;epoch++) {
    const heat=unit(activity*internalK/(8+15*activity)*Math.exp(-ageYears*(epoch-.5)/epochs/5e9));
    const end=Math.floor((count+eruptions)*Math.sqrt(epoch/epochs));
    for (;cursor<end;cursor++) {
      const random=(k:number)=>hash(cursor,k,831,seed);
      const time=((cursor+.5)/(count+eruptions))**2;
      const age=Math.min(3,duration*(1-time));
      const lava=Math.floor((cursor+1)*eruptions/(count+eruptions))>Math.floor(cursor*eruptions/(count+eruptions));
      const b=2*random(1)-1, r=Math.sqrt(1-b*b), angle=TAU*random(2);
      const a=r*Math.cos(angle), c=r*Math.sin(angle);
      if (lava) {
        const {i,j,k,u,v,w}=locate(a,b,c);
        const vent=u>v && u>w ? i : v>w ? j : k;
        const pulse=.0012*radiusM**2*scaleKm*1000*(.025+.13*random(0))*heat;
        supplied+=pulse;
        erupt(s,vent,pulse,1320+280*heat,1-ironFraction);
      } else {
        const projectileM=radiusM*Math.min(.04,.0016/Math.sqrt(.0015+random(0)));
        const speed=7000+13000*random(3);
        const energy=.5*(4*Math.PI/3*projectileM**3*3000)*speed**2;
        const radius=Math.min(.32,excavationRadius(energy,s.density,gravity,s.strength)/radiusM);
        const km=radius*radiusKm;
        if (random(4)>Math.exp(-pressureBar*20/(gravity*km))) continue;
        const profile=impactProfile(km,gravity,iceFraction,unit(age),.32*scaleKm);
        const survival=Math.exp(-age*(.64+1.6*activity+iceFraction));
        for (let j=0;j<profile.length;j++) profile[j]*=survival;
        impact({x:a,y:b,z:c,radius,age,profile});
      }
    }
    // Effective production of loose regolith under an insulating cover.
    for (let i=0;i<n;i++) {
      const depth=ageYears/epochs*1e-8*(1+heat)*Math.exp(-soil[i]/25);
      rock[i]-=depth; soil[i]+=depth;
      changes[i]=rock[i]+soil[i];
    }
    relaxSlopes(s,4,ageYears/epochs*(.01+.12*iceFraction)*gravity/1.6);
    for (let i=0;i<n;i++) transported+=area[i]*Math.max(0,rock[i]+soil[i]-changes[i]);
  }
  const budget={initial,supplied,excavated,transported,final:volume(s)};
  const correction=field();
  for (let i=0;i<n;i++) correction[i]=(rock[i]+soil[i]-reference[i])/1000;

  return {sample:surfaceSampler(grid,cells,seed,scaleKm,activity,iceFraction,bedrock,correction,soil,basalt),
    scaleKm,radiusKm,budget};
}

// Keep transient simulation arrays out of the cached closure.
function surfaceSampler(grid:ReturnType<typeof surfaceGrid>,cells:Map<number,Impact[]>,seed:number,
  scaleKm:number,activity:number,iceFraction:number,bedrock:(x:number,y:number,z:number)=>number,
  correction:Float64Array,soil:Float64Array,basalt:Float64Array) {
  const {locate}=grid;
  // Saturate at the cell before interpolation. Exponentiating interpolated
  // depths makes a deep, isolated deposit paint its entire incident fan.
  const coverBySoil=soil.map(depth=>1-Math.exp(-depth/55));
  function sample(a:number,b:number,c:number,initialKm=bedrock(a,b,c)*scaleKm) {
    const {i,j,k,u,v,w}=locate(a,b,c);
    let heightKm=initialKm+u*correction[i]+v*correction[j]+w*correction[k];
    const cover=unit(u*basalt[i]+v*basalt[j]+w*basalt[k]);
    const sedimentM=Math.max(0,u*soil[i]+v*soil[j]+w*soil[k]);
    const sedimentCover=unit(u*coverBySoil[i]+v*coverBySoil[j]+w*coverBySoil[k]);
    let ejecta=0;
    const events=cells.get(key(cell(a),cell(b),cell(c)));
    if (events) for (const event of events) {
      const {radius,age}=event;
      const d2=(a-event.x)**2+(b-event.y)**2+(c-event.z)**2;
      if (d2>=(radius*2.15)**2) continue;
      const irregularity=noise(4*a/radius,4*b/radius,4*c/radius,seed+947)-.5;
      const d=Math.sqrt(d2)/radius*(1+.10*irregularity);
      if (d>=2) continue;
      heightKm+=profileAt(event,d);
      const survival=Math.exp(-age*(.64+1.6*activity+iceFraction));
      ejecta=ejecta*(1-smooth((1.08-d)/.26)*survival)+survival**2*smooth((d-.74)/.25)*smooth(2-d)*(.7+.6*irregularity);
    }
    return {heightKm,basalt:cover,sedimentM,sedimentCover,ejecta:unit(ejecta)*(1-cover)};
  }
  return sample;
}

function profileAt(event:Impact,d:number) {
  const u=d*bins, j=Math.floor(u);
  return mix(event.profile[j],event.profile[j+1],u-j);
}
