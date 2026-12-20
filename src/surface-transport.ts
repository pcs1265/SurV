import { eruptWasm } from './surface-wasm';
import type { SurfaceGrid } from './surface-grid';

// SI units. A single bulk density per body makes thickness*area a
// conservative mass coordinate even across phase changes.
export function surfaceState(grid: SurfaceGrid, radiusM: number, gravity: number, ice: number) {
  if (![radiusM,gravity,ice].every(Number.isFinite) || radiusM<=0 || gravity<=0 || ice<0 || ice>1)
    throw new RangeError('Invalid surface parameters');
  const {field} = grid;
  const area = grid.area.map(a => a*radiusM**2);
  const distance = grid.arc.map(a => a*radiusM);
  const density = 1/((1-ice)/2800+ice/920);
  const strength = 2e6*(1-.92*ice);
  return {grid,area,distance,density,gravity,ice,strength,
    active:undefined as Uint32Array | undefined,
    flux:new Float64Array(grid.from.length), rock:field(), soil:field(), basalt:field(), delta:field(), out:field()};
}
export type Surface = ReturnType<typeof surfaceState>;

export function volume(s: Surface) {
  return s.area.reduce((sum,a,i)=>sum+a*(s.rock[i]+s.soil[i]),0);
}

// Simultaneous fluxes. Each of at most six incident links requests less
// than 1/6 of the pair's equalising volume. A shared donor limiter is
// applied before crediting either side.
function transfer(s: Surface, mobile: Float64Array, lavaMobility: number, creepM2: number) {
  const {grid:{from,to},area,distance,rock,soil,gravity,density,ice,strength,out,delta}=s;
  const molten = mobile!==soil;
  const repose = Math.tan((34-11*ice)*Math.PI/180);
  const cohesionHead = (80+300*ice)/(density*gravity);
  const rockHead = strength/(density*gravity);
  delta.fill(0); out.fill(0);
  const flux = s.flux;
  // For a local pulse visit only links incident to a wet donor. Both
  // passes use the same frozen depth, including links with two wet ends.
  const active = molten ? s.active : undefined;
  let length=from.length;
  if (active) {
    length=0;
    for (let i=0;i<mobile.length;i++) if (mobile[i]>0) {
      for (let k=6*i;k<6*i+6;k++) {
        const e=s.grid.edges[k];
        if (e<0) break;
        if (from[e]===i || !mobile[from[e]]) active[length++]=e;
      }
    }
  }
  for (let index=0;index<length;index++) {
    const e=active ? active[index] : index;
    flux[e]=0;
    let i=from[e], j=to[e];
    let drop=rock[i]+soil[i]-(rock[j]+soil[j]);
    if (molten) drop+=mobile[i]-mobile[j];
    if (drop<0) { const tmp=i; i=j; j=tmp; drop=-drop; }
    const d=distance[e];
    let head=0;
    if (molten) {
      if (mobile[i]<=0) continue;
      head=Math.min(drop,lavaMobility*Math.min(20,mobile[i])**3/(d*d)*drop);
    } else {
      const failure=Math.max(0,drop-repose*d-cohesionHead);
      const fracture=Math.max(0,drop-1.35*repose*d-rockHead);
      const creep=Math.min(drop,creepM2*drop/(d*d));
      head=Math.max(Math.min(mobile[i],failure+creep),.65*fracture);
    }
    if (head<=0) continue;
    const amount=.15*head/(1/area[i]+1/area[j]);
    flux[e]=i===from[e] ? amount : -amount;
    out[i]+=amount;
  }
  let maxDepth=0;
  for (let i=0;i<out.length;i++) {
    if (!out[i]) continue;
    const depth=out[i]/area[i];
    if (!molten && depth>soil[i]) {
      rock[i]-=depth-soil[i];
      soil[i]=depth;
    }
    out[i]=Math.min(1,mobile[i]/depth);
  }
  for (let index=0;index<length;index++) {
    const e=active ? active[index] : index;
    if (!flux[e]) continue;
    const i=from[e],j=to[e];
    const amount=flux[e]*out[flux[e]>0 ? i : j];
    delta[i]-=amount; delta[j]+=amount;
  }
  for (let i=0;i<delta.length;i++) {
    const change=delta[i]/area[i];
    mobile[i]=Math.max(0,mobile[i]+change);
    maxDepth=Math.max(maxDepth,Math.abs(change));
    if (!molten && change>0) s.basalt[i]*=Math.exp(-change/10);
  }
  return maxDepth;
}

export function relaxSlopes(s: Surface, steps: number, creepM2=0) {
  if (!Number.isInteger(steps) || steps<0 || !Number.isFinite(creepM2) || creepM2<0)
    throw new RangeError('Invalid relaxation');
  for (let step=0;step<steps;step++)
    if (transfer(s,s.soil,0,creepM2/steps)<1e-6) return step+1;
  return steps;
}

// Single coeval pulse. The effective mobile depth for velocity is capped
// by a channel scale so a thick unresolved source cannot cross the globe.
export function erupt(s: Surface, vent: number, volumeM3: number, kelvin: number, silica: number) {
  if (!Number.isInteger(vent) || vent<0 || vent>=s.grid.n || ![volumeM3,kelvin,silica].every(Number.isFinite)
      || volumeM3<0 || kelvin<=0 || silica<0 || silica>1) throw new RangeError('Invalid eruption');
  if (eruptWasm(s,vent,volumeM3,kelvin,silica)) return;
  s.active ??= new Uint32Array(s.grid.from.length);
  const lava=s.grid.field();
  lava[vent]=volumeM3/s.area[vent];
  const dt=86400;
  for (let step=0;step<24 && kelvin>1150;step++) {
    const viscosity=100*Math.exp(23000*(1/kelvin-1/1500)+5*silica);
    const mobility=s.density*s.gravity*dt/(3*viscosity);
    transfer(s,lava,mobility,0);
    kelvin=300+(kelvin-300)*Math.exp(-1/55);
  }
  for (let i=0;i<lava.length;i++) if (lava[i]>0) {
    // A fractional cover leaves the exposed part of the soil mobile.
    const buried=s.soil[i]*(1-Math.exp(-lava[i]/2));
    s.rock[i]+=lava[i]+buried;
    s.soil[i]-=buried;
    s.basalt[i]=1-(1-s.basalt[i])*Math.exp(-lava[i]/30);
  }
}
