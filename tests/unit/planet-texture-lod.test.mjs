import assert from 'node:assert/strict';
import test from 'node:test';
import { baseTextureWidth, desiredTextureLod, extraTextureBytes, maximumTextureLod,
  nextTextureUpgrade, planTextureLod, surfaceFootprint, terrainTextureBytes, textureEvictions, textureLodBudget, trimTextureBudget } from '../../src/planet-texture-lod.ts';

const demand = (key, radius, extra = {}) => ({ key, radius, terrain:'rock', distance:10, focused:false, previous:64, maximum:2048, ...extra });
const resident = (key, width, terrain='rock') => ({key,width,terrain});
const generous = textureLodBudget(false,false);

test('foreground moon is upgraded even when the larger parent is already detailed', () => {
  const plan = planTextureLod([demand('planet',200),demand('moon',70,{distance:2})],generous);
  assert.equal(plan.targets.get('planet'),2048);
  assert.equal(plan.targets.get('moon'),512);
  assert.deepEqual(nextTextureUpgrade(plan,[resident('planet',2048),resident('moon',64)]),{key:'moon',width:512});
  assert.equal(nextTextureUpgrade(plan,[resident('planet',2048),resident('moon',512)]),undefined);
});

test('staged jobs favor unresolved surfaces over refining a large resident', () => {
  const plan=planTextureLod([demand('planet',240),demand('moon',42)],generous);
  const first=nextTextureUpgrade(plan,[resident('planet',64),resident('moon',64)]);
  assert.deepEqual(first,{key:'planet',width:512});
  const second=nextTextureUpgrade(plan,[resident('planet',512),resident('moon',64)]);
  assert.deepEqual(second,{key:'moon',width:512});
  assert.deepEqual(nextTextureUpgrade(plan,[resident('planet',512),resident('moon',512)]),{key:'planet',width:2048});
});

test('hysteresis, invalid radius and device limits', () => {
  assert.equal(desiredTextureLod(9,64,2048),64);
  assert.equal(desiredTextureLod(10,64,2048),128);
  assert.equal(desiredTextureLod(8,128,2048),128);
  assert.equal(desiredTextureLod(7,128,2048),64);
  assert.equal(desiredTextureLod(999,2048,512),512);
  for (const radius of [0,-1,NaN,Infinity]) assert.equal(desiredTextureLod(radius,2048,2048),baseTextureWidth);
  assert.equal(maximumTextureLod(4096,4096,false,false),2048);
  assert.equal(maximumTextureLod(4096,4096,true,false),1024);
  assert.equal(maximumTextureLod(4096,4096,false,true),1024);
  assert.equal(maximumTextureLod(512,4096,false,false),512);
  assert.equal(maximumTextureLod(4096,80,false,false),256);
  assert.equal(maximumTextureLod(1,1,false,false),64);
});

test('byte accounting includes cube mips and liquid maps, gas has no mips', () => {
  const raw=6*20*20*8;
  assert.equal(terrainTextureBytes('rock',64,false),raw);
  assert.equal(terrainTextureBytes('rock',64),6*8*(400+100+25+4+1));
  assert.equal(terrainTextureBytes('ocean',64),terrainTextureBytes('rock',64)*1.5);
  assert.equal(terrainTextureBytes('gas',512),512*512*2);
  assert.equal(extraTextureBytes('rock',64),0);
  assert.ok(textureLodBudget(true,false)<generous);
  assert.ok(textureLodBudget(false,true)<textureLodBudget(true,false));
});

test('small budget gives both surfaces a tier before spending on refinement', () => {
  const budget=2*extraTextureBytes('rock',128);
  const plan=planTextureLod([demand('planet',999),demand('moon',80)],budget);
  assert.equal(plan.targets.get('planet'),128);
  assert.equal(plan.targets.get('moon'),128);
  assert.equal(plan.bytes,budget);
  const none=planTextureLod([demand('planet',100)],0);
  assert.equal(none.targets.get('planet'),64);
});

test('keep spare detail, evict only over-target entries when necessary', () => {
  const budget=extraTextureBytes('rock',512)+extraTextureBytes('rock',256);
  const plan=planTextureLod([demand('planet',42),demand('moon',22)],budget);
  const upgrade={key:'moon',width:256};
  const current=[resident('planet',512),resident('moon',64),resident('offscreen',512)];
  assert.deepEqual(textureEvictions(plan,current,upgrade,budget),['offscreen']);
  assert.deepEqual(textureEvictions(plan,current.slice(0,2),upgrade,budget),[]);
  assert.equal(textureEvictions(plan,current,{key:'moon',width:1024},budget),undefined);
  assert.equal(textureEvictions(plan,current,{key:'missing',width:256},budget),undefined);
  assert.equal(textureEvictions(plan,[resident('moon',256)],upgrade,budget),undefined);
  assert.equal(textureEvictions(plan,current.slice(0,2),upgrade,1),undefined);
});

test('focus and distance break allocation contention without eliminating other surfaces', () => {
  const plan=planTextureLod([demand('a',50),demand('b',50,{distance:2}),demand('c',40,{focused:true})],generous);
  assert.deepEqual(plan.order,['c','b','a']);
  assert.deepEqual(planTextureLod([demand('b',50),demand('a',50)],generous).order,['a','b']);
});

test('mixed terrains never exceed planned or installed budget under repeated changes', () => {
  for (const budget of [0,textureLodBudget(false,true),textureLodBudget(true,false),generous]) {
    let current=[resident('p',64,'ocean'),resident('m',64),resident('g',64,'gas'),resident('s',64,'ice')];
    for (let t=0;t<24;t++) {
      const demands=current.filter((_,i)=>(t+i)%5!==0).map((r,i)=>demand(r.key,20+(t*37+i*61)%260,{terrain:r.terrain,previous:r.width,focused:i===1}));
      const plan=planTextureLod(demands,budget);
      assert.ok(plan.bytes<=budget);
      for(let step=0;step<32;step++) {
        const job=nextTextureUpgrade(plan,current);
        if(!job)break;
        const evictions=textureEvictions(plan,current,job,budget);
        assert.ok(evictions,'budget plan must admit every requested upgrade');
        current=current.map(r=>({...r,width:evictions.includes(r.key)?64:r.key===job.key?job.width:r.width}));
        assert.ok(current.reduce((sum,r)=>sum+extraTextureBytes(r.terrain,r.width),0)<=budget);
      }
      assert.equal(nextTextureUpgrade(plan,current),undefined);
    }
  }
});

test('screen-space footprint handles off-axis perspective, orthographic and near-plane cases', () => {
  const f = 100;
  const centered = surfaceFootprint(1,0,0,5,f,f,500,true);
  assert.ok(Math.abs(centered - 100/Math.sqrt(24)) < 1e-10);
  assert.ok(surfaceFootprint(1,4,0,5,f,f,500,true) > centered);
  assert.equal(surfaceFootprint(1,0,0,1,f,f,500,true),500);
  assert.equal(surfaceFootprint(1,0,0,5,100,200,500,false),200);
  assert.equal(surfaceFootprint(1,0,0,5,100,200,20,false),20);
  assert.equal(surfaceFootprint(0,0,0,5,f,f,500,true),0);
  assert.equal(surfaceFootprint(1,0,0,5,f,f,0,true),0);
});

test('budget shrink works without a pending upgrade and protects requested detail', () => {
  const budget = extraTextureBytes('rock',256);
  const plan = planTextureLod([demand('moon',22)],budget);
  const current = [resident('moon',256),resident('offscreen',2048)];
  assert.deepEqual(trimTextureBudget(plan,current,budget),['offscreen']);
  assert.deepEqual(trimTextureBudget(plan,current.slice(0,1),budget),[]);
  assert.equal(trimTextureBudget(plan,current,0),undefined);
});

test('near-tied budget allocations retain a resident tier without starving a stronger demand', () => {
  const budget=extraTextureBytes('rock',256)+extraTextureBytes('rock',128);
  const plan=planTextureLod([demand('a',25),demand('b',24,{resident:256})],budget);
  assert.equal(plan.targets.get('b'),256);
  assert.equal(plan.targets.get('a'),128);
  const changed=planTextureLod([demand('a',36),demand('b',24,{resident:256})],budget);
  assert.equal(changed.targets.get('a'),256);
  assert.equal(changed.targets.get('b'),128);
});


// Reference algorithm before candidate pruning. Preserve exact map order,
// targets, allocation priority and byte accounting over changing demands.
function unprunedPlan(demands,budget){
 const rank=(a,b,tier)=>{
   const score=d=>d.radius*(d.focused?1.5:1)*(tier!==undefined&&(d.resident??64)>=tier?1.15:1);
   return score(b)-score(a)||a.distance-b.distance||a.key.localeCompare(b.key);
 };
 const sorted=[...demands].sort((a,b)=>rank(a,b)),desired=new Map(),targets=new Map();let bytes=0;
 for(const d of sorted){desired.set(d.key,desiredTextureLod(d.radius,d.previous,d.maximum));targets.set(d.key,64);}
 for(const width of [128,256,512,1024,2048]){
   for(const d of [...sorted].sort((a,b)=>rank(a,b,width))){
     const current=targets.get(d.key);
     if(width>desired.get(d.key)||current!==width/2)continue;
     const delta=extraTextureBytes(d.terrain,width)-extraTextureBytes(d.terrain,current);
     if(bytes+delta>budget)continue;
     targets.set(d.key,width);bytes+=delta;
   }
 }
 return {desired,targets,order:sorted.map(d=>d.key),bytes};
}
test('pruned tier planning exactly matches previous allocation policy under mixed demands',()=>{
 const widths=[64,128,256,512,1024,2048],terrains=['gas','ocean','rock','ice','desert'];
 for(let t=0;t<32;t++){
   const demands=Array.from({length:32},(_,i)=>demand('body'+i,(i*31+t*17)%220,{
     terrain:terrains[(i+t)%5],distance:(i+t)%7,focused:(i+t)%11===0,
     previous:widths[(i+t)%6],resident:widths[(i*3+t)%6],maximum:widths[(i*7+t)%6],
   }));
   for(const budget of [0,100000,textureLodBudget(false,true),generous])
     assert.deepEqual(planTextureLod(demands,budget),unprunedPlan(demands,budget));
 }
});
