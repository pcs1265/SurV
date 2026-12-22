import test from 'node:test';
import assert from 'node:assert/strict';
import {createFixedStep} from '../../src/engine/physics/fixed-step.ts';
import {stepPointMotion} from '../../src/engine/physics/point-motion.ts';
test('fixed ticks are independent of presentation cadence',()=>{
 const run=frames=>{const clock=createFixedStep(1/120,8);let state={positionMeters:[0,0,0],velocityMetersPerSecond:[0,0,0]};
 for(const dt of frames)clock.advance(dt,step=>{state=stepPointMotion(state,[1,0,0],step,()=>({status:'clear'})).state;});
 return {state,tick:clock.tick};};
 const a=run(Array(30).fill(1/30)),b=run(Array(144).fill(1/144));
 assert.deepEqual(a,b);assert.equal(a.tick,120);
});
test('blocked ticks retain elapsed time and catch-up is bounded',()=>{
 const clock=createFixedStep(.01,3);
 const blocked=clock.advance(.1,()=>false);assert.equal(blocked.tick,0);assert.equal(blocked.pending,10);assert.equal(blocked.blocked,true);
 assert.equal(clock.advance(0,()=>{}).tick,3);
 assert.equal(clock.advance(0,()=>{}).tick,6);
 assert.equal(clock.advance(0,()=>{}).tick,9);
 assert.equal(clock.advance(0,()=>{}).tick,10);
 clock.reset();assert.equal(clock.tick,0);
 assert.throws(()=>clock.advance(-1,()=>{}),/Invalid/);
});
test('point motion stops inward velocity at impact; unavailable leaves state untouched',()=>{
 const state={positionMeters:[0,0,1],velocityMetersPerSecond:[1,0,-10]};
 const hit=stepPointMotion(state,[0,0,0],.2,()=>({status:'hit',fraction:.5,pointMeters:[.1,0,0],normal:[0,0,1]}));
 assert.deepEqual(hit.state,{positionMeters:[.1,0,0],velocityMetersPerSecond:[1,0,0]});
 const blocked=stepPointMotion(state,[0,0,0],.2,()=>({status:'unavailable'}));assert.equal(blocked.state,state);assert.equal(blocked.advanced,false);
});
