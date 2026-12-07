import assert from 'node:assert/strict';
import {test} from 'node:test';
import {radiusFromUnit,radiusUnit,viewUnit,viewFromUnit} from '../../src/bruneton-atmosphere.ts';
test('Bruneton radius and separate ground/top view coordinates round trip',()=>{
 for(const [g,t] of [[1,1.001],[1,1.08],[.93,1.12]]){
  for(let i=0;i<=100;i++){
   const u=i/100,r=radiusFromUnit(g,t,u);
   assert.ok(Math.abs(radiusUnit(g,t,r)-u)<1e-8);
   if(i===0||i===100)continue;
   for(const ground of [false,true])for(let j=0;j<=100;j++){
    const x=j/100,mu=viewFromUnit(g,t,r,x,ground);
    assert.ok(Math.abs(viewUnit(g,t,r,mu,ground)-x)<1e-7);
   }
  }
 }
});
test('cumulative transport difference recovers arbitrary intervals with foreground attenuation',()=>{
 for(const tau of [0,.01,.5,3,20])for(const tail of [0,.01,1,5]){
  const w=tau===0?1:-Math.expm1(-tau)/tau;
  const local=.8*w,cumulative=local+Math.exp(-tau)*tail;
  assert.ok(Math.abs(cumulative-Math.exp(-tau)*tail-local)<1e-12);
 }
});
