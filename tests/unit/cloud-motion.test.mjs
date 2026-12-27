import test from 'node:test';
import assert from 'node:assert/strict';
import { planets } from '../../src/planets.ts';
import { catalogAtmosphere } from '../../src/engine/atmosphere/catalog-atmosphere.ts';
import { createSceneAtmosphere } from '../../src/engine/atmosphere/scene-volume.ts';
import { createCloudMotion } from '../../src/engine/atmosphere/cloud-motion.ts';
import { createCloudPlayback } from '../../src/engine/atmosphere/cloud-motion-client.ts';
import { atmosphericBudget } from '../../src/engine/atmosphere/dynamics.ts';

const catalog=id=>catalogAtmosphere(planets.find(p=>p.id===id));
const sum=a=>a.reduce((total,x)=>total+x,0);
const near=(a,b,tolerance)=>assert.ok(Math.abs(a-b)<=tolerance*Math.max(1,Math.abs(a)),a+' vs '+b);

for(const id of ['selene','nereid']){
  test(id+' retains its multicomponent state across optical snapshots',()=>{
    const {environment}=catalog(id);
    const scene=createSceneAtmosphere(environment);
    const state=scene.circulation.state;
    const initial=atmosphericBudget(state),a=scene.snapshot();
    assert.equal(state.traceMassKg.length,id==='nereid'?1:0);
    const trace=state.traceMassKg[0];
    const mass=trace&&sum(trace);
    if(trace){
      const tag=state.volume.particles.find(p=>p.massKg===trace);
      assert.ok(mass>0&&mass<sum(state.condensates.find(c=>c.species==='ammonia').particles.massKg));
      const [r,g,b]=tag.extinctionEfficiency;
      assert.ok(b>g&&g>r);
    }
    scene.advance(.1);
    const final=atmosphericBudget(state),b=scene.snapshot();
    assert.equal(state.timeSeconds,.1);
    assert.notDeepEqual(a.extinction,b.extinction);
    assert.ok(b.extinction.every(x=>Number.isFinite(x)&&x>=0));
    near(initial.energyJ,final.energyJ,1e-10);
    for(const gas of Object.keys(initial.speciesKg))near(initial.speciesKg[gas],final.speciesKg[gas],1e-10);
    if(trace)near(mass,sum(trace),1e-10);
  });
}

test('vortex replay conserves integrated particle cross section and respects poles',()=>{
  const {appearance}=catalog('nereid');
  const width=256,height=129;
  const data=Float32Array.from({length:width*height},(_,i)=>{
    const lat=Math.PI*Math.floor(i/width)/(height-1);
    return 1+.7*Math.sin(lat)*Math.sin(32*Math.PI*(i%width)/width);
  });
  const base={width,height,data};
  const columns=Float64Array.from({length:width*height},(_,i)=>1+Math.floor(i/width)/height);
  const sample=createCloudMotion({base,width,height,columns,resolution:24},appearance.physical,appearance.seed);
  const integral=d=>d.reduce((s,x,i)=>s+x*columns[i]*Math.sin(Math.PI*Math.floor(i/width)/(height-1)),0);
  const a=sample(0),b=sample(86400);
  assert.notDeepEqual(a.data,b.data);
  assert.deepEqual(a.data,sample(0).data);
  for(const frame of [a,b]){
    near(integral(frame.data),integral(data),1e-7);
    for(const start of [0,width*(height-1)])assert.equal(new Set(frame.data.slice(start,start+width)).size,1);
  }
  assert.throws(()=>sample(NaN),RangeError);
});

test('playback coalesces requests and drops replies after disposal',()=>{
  const worker=new EventTarget(),requests=[],frames=[];
  worker.postMessage=x=>requests.push(x);
  let terminated=0;
  worker.terminate=()=>terminated++;
  const playback=createCloudPlayback({}, {}, 1,x=>frames.push(x),()=>worker);
  const reply=data=>worker.dispatchEvent(new MessageEvent('message',{data}));
  playback.advance(0);
  assert.equal(requests.length,0);
  playback.advance(1);playback.advance(2);playback.advance(3);
  assert.equal(requests.length,1);
  reply(1);
  assert.deepEqual(requests.map(r=>r.seconds),[3600,10800]);
  assert.ok(requests[0].init&&!requests[1].init);
  reply(3);
  playback.advance(4);playback.advance(3);reply(4);
  playback.advance(0);playback.dispose();reply(0);
  assert.equal(terminated,1);
  assert.deepEqual(frames,[1,3]);
});
