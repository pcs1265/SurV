import test from 'node:test';
import assert from 'node:assert/strict';
import {composeTransport,applyTransport,visibleDiskFraction,stellarVisibility} from '../../src/engine/rendering/core/light-transport.ts';
test('ordered RGB transport composes independently of grouping',()=>{
 const a={radiance:[1,2,3],transmission:[.5,.25,1]},b={radiance:[2,4,6],transmission:[.5,1,.25]},c=[8,8,8];
 assert.deepEqual(applyTransport(composeTransport(a,b),c),applyTransport(a,applyTransport(b,c)));
 assert.notDeepEqual(composeTransport(a,b),composeTransport(b,a));
});
test('stellar disk has full, total, annular and partial visibility',()=>{
 assert.equal(visibleDiskFraction(3,1,1),1);
 assert.equal(visibleDiskFraction(0,2,1),0);
 assert.equal(visibleDiskFraction(0,.5,1),.75);
 assert.ok(visibleDiskFraction(1,1,1)>.5&&visibleDiskFraction(1,1,1)<1);
});
test('offscreen casters block local direct light only between receiver and star',()=>{
 const receiver=[1e6,0,0],zero=[0,0,0],light={position:[1e6,0,10],radius:1};
 assert.equal(stellarVisibility(receiver,zero,light,[{position:[1e6,0,5],radius:1}]),0);
 assert.equal(stellarVisibility(receiver,zero,light,[{position:[1e6,0,5],radius:.25}]),.75);
 assert.equal(stellarVisibility(receiver,zero,light,[{position:[1e6,0,11],radius:1},{position:[1e6,0,-5],radius:1}]),1);
});
