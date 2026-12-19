import test from 'node:test';
import assert from 'node:assert/strict';
import {surfaceGrid} from '../../src/surface-grid.ts';
import {surfaceState,volume,relaxSlopes,erupt} from '../../src/surface-transport.ts';
import {simulateGeology,excavationRadius} from '../../src/geology.ts';
import {historyFor,releaseSurfaceHistory} from '../../src/terrain.ts';
import {terrainCacheKey} from '../../src/terrain-cache.ts';
import {createStartupAssets} from '../../src/startup-assets.ts';

const grid=surfaceGrid(3);
const state=(g=2,ice=0)=>surfaceState(grid,1000,g,ice);
function near(a,b,eps=1e-11) {
  assert.ok(Math.abs(a-b)<=eps*Math.max(1,Math.abs(b)),a+' differs from '+b);
}

test('closed sphere, orientation balance, continuous interpolation and refinement',()=>{
  let previous=Infinity;
  for(let level=1;level<=5;level++){
    const {area,x,y,z,n,from,to,arc,locate}=surfaceGrid(level);
    near(area.reduce((a,b)=>a+b),4*Math.PI);
    const degree=new Uint8Array(n);
    const links=new Set();
    for(let e=0;e<from.length;e++){
      const i=from[e],j=to[e];
      assert.ok(i<j&&arc[e]>0);
      degree[i]++;degree[j]++;
      links.add(i*n+j);
    }
    assert.equal(links.size,3*n-6);
    assert.equal(degree.filter(v=>v===5).length,12);
    assert.ok(degree.every(v=>v===5||v===6));
    for(const axis of [x,y,z]){
      near(axis.reduce((s,v,i)=>s+area[i]*v*v,0),4*Math.PI/3);
      near(from.reduce((s,i,e)=>s+(axis[i]-axis[to[e]])**2,0),
        arc.reduce((s,d)=>s+2*(1-Math.cos(d)),0)/3);
    }
    let error=0;
    for(let m=0;m<=1024;m++){
      const b=m/512-1,r=Math.sqrt(1-b*b),a=r*Math.cos(m*2.4),c=r*Math.sin(m*2.4);
      const {i,j,k,u,v,w}=locate(a,b,c);
      assert.ok(Math.min(u,v,w)>-1e-9);
      error+=Math.abs(u*x[i]+v*x[j]+w*x[k]-a);
    }
    assert.ok(error<previous*.32);
    previous=error;
    for(let e=0;e<from.length;e+=19){
      const a=from[e], b=to[e];
      function side(epsilon){
        const {i,j,k,u,v,w}=locate(x[a]+x[b]+epsilon,y[a]+y[b],z[a]+z[b]);
        return u*Math.cos(i)+v*Math.cos(j)+w*Math.cos(k);
      }
      near(side(-1e-10),side(1e-10),1e-7);
    }
  }
});

test('flat stability, downhill transport, finite supply, fracture and arrest',()=>{
  const s=state();
  s.soil.fill(5);
  assert.equal(relaxSlopes(s,30),1);
  assert.ok(s.soil.every(h=>h===5));
  s.soil[0]=650;
  const initial=volume(s);
  relaxSlopes(s,1);
  assert.ok(s.soil[0]<650 && s.soil.some((v,i)=>i&&v>5));
  assert.ok(s.rock.every(v=>v===0));
  assert.ok(relaxSlopes(s,1000)<1000);
  near(volume(s),initial);
  assert.ok(s.soil.every(v=>Number.isFinite(v)&&v>=0));
  assert.equal(relaxSlopes(s,1),1);
  function fractured(g,ice){
    const f=state(g,ice);
    f.rock[0]=400;
    const before=volume(f);
    relaxSlopes(f,20);
    near(volume(f),before);
    return 400-f.rock[0];
  }
  assert.equal(fractured(.1,0),0);
  assert.ok(fractured(10,0)>0);
  assert.ok(fractured(2,.9)>fractured(2,0));
});

test('a closed divide blocks lava, a gap permits flow, cooling limits runout',()=>{
  function run(gap,temp,silica){
    const s=state();
    const neighbours=Array.from(grid.to).filter((_,e)=>grid.from[e]===0);
    for(const i of neighbours)s.rock[i]=400;
    const pass=neighbours[0];
    if(gap)s.rock[pass]=0;
    const pulse=100*s.area[0];
    const initial=volume(s);
    erupt(s,0,pulse,temp,silica);
    near(volume(s),initial+pulse);
    assert.ok(s.rock.every(Number.isFinite));
    return s.rock[0];
  }
  near(run(false,1550,0),100);
  near(run(true,1100,0),100);
  assert.ok(run(true,1550,0)<run(true,1190,1));
});

test('whole history conserves material including eruptions, ages and resolves impacts',()=>{
  const body={radiusKm:800,gravity:.8,activity:.6,iceFraction:.2,pressureBar:0,reliefScale:2};
  for(const seed of [8,39,100]){
    const {budget}=simulateGeology(seed,body,(x,y)=>.15*x+.3*y);
    assert.ok(budget.excavated>0 && budget.transported>0 && budget.supplied>0);
    near(budget.final-budget.initial,budget.supplied,1e-8);
  }
  const fresh=simulateGeology(8,{...body,ageYears:0},()=>0);
  near(fresh.budget.final,0);
  assert.ok(excavationRadius(1e18,2500,1,1e6)>excavationRadius(1e17,2500,1,1e6));
  assert.throws(()=>surfaceGrid(7),RangeError);
  assert.throws(()=>state(-1),RangeError);
  assert.throws(()=>relaxSlopes(state(),.1),RangeError);
  assert.throws(()=>erupt(state(),-1,100,1500,.5),RangeError);
  assert.throws(()=>simulateGeology(1,body,()=>NaN),RangeError);
});

test('LOD reuse, version keys, release and startup cancellation',async t=>{
  const a={seed:42,terrain:'rock'};
  const first=historyFor(a);
  assert.equal(historyFor({...a}),first);
  assert.equal(JSON.parse(terrainCacheKey(a,64)).at(-1),14);
  releaseSurfaceHistory();
  assert.notEqual(historyFor(a),first);
  const original=globalThis.Worker;
  t.after(()=>{globalThis.Worker=original;});
  let terminated=false,posts=0;
  globalThis.Worker=class extends EventTarget{
    postMessage(){posts++;}
    terminate(){terminated=true;}
  };
  const assets=createStartupAssets();
  const ready=assets.prepare([],()=>{});
  const load=assets.loadBase(a);
  assert.equal(assets.loadBase(a),load);
  assert.equal(posts,2);
  assets.dispose();
  await Promise.all([assert.rejects(ready,/cancelled/),assert.rejects(load,/cancelled/)]);
  assert.ok(terminated);
});

test('creep of a smooth degree-one slope converges independent of rotation',()=>{
  let previous=Infinity;
  for(let level=1;level<=5;level++){
    const g=surfaceGrid(level);
    const s=surfaceState(g,1e5,1.6,0);
    function decay(a,b,c){
      for(let i=0;i<g.n;i++)s.rock[i]=a*g.x[i]+b*g.y[i]+c*g.z[i];
      s.soil.fill(100);
      relaxSlopes(s,1,1e6);
      // Project transferred depth back onto the original spherical mode.
      return s.soil.reduce((sum,h,i)=>sum+g.area[i]*(100-h)*s.rock[i],0)*1e4*3/(4*Math.PI);
    }
    const aligned=decay(1,0,0);
    near(aligned,decay(.36,.48,.8),1e-8);
    // Six equal links, mean projection cos² = 1/2, pair weight 0.15/2.
    const error=Math.abs(aligned-.225);
    assert.ok(error<.4*previous);
    previous=error;
  }
});
