import test from 'node:test';
import assert from 'node:assert/strict';
import {advanceFlightElapsed,advanceScaleProgress} from '../../src/flight-clock.ts';
test('dropped frames do not stretch analytic flight time',()=>{
 const total=[8,120,250,622].reduce((elapsed,delta)=>advanceFlightElapsed(elapsed,delta,1000),0);
 assert.equal(total,1000);
 assert.equal(advanceFlightElapsed(50,-20,1000),50);
 assert.equal(advanceFlightElapsed(50,NaN,1000),50);
});
test('scale progress respects both directions and endpoints',()=>{
 assert.equal(advanceScaleProgress(.25,1,250,1000),.5);
 assert.equal(advanceScaleProgress(.75,0,250,1000),.5);
 assert.equal(advanceScaleProgress(.9,1,250,1000),1);
 assert.equal(advanceScaleProgress(.1,0,250,1000),0);
});
