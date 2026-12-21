import test from 'node:test';
import assert from 'node:assert/strict';
import {galaxyReference,systemReference,systemToGalaxy,galaxyToSystem,metersPerLightYear,metersPerSystemUnit} from '../../src/engine/coordinates/space-reference.ts';
import {systemGalaxyFrame} from '../../src/scale-flight.ts';
test('live scale-flight conversions retain the original astronomical units',()=>{
 const origin=[30000,-15,12000],local=[1000000,-20000,300];
 const units=9_460_730_472_580.8/6378.1;
 const expected=origin.map((v,i)=>v+local[i]/units);
 const absolute=systemToGalaxy(local,origin);
 for(let i=0;i<3;i++)assert.ok(Math.abs(expected[i]-absolute[i])<1e-11);
 const recovered=galaxyToSystem(absolute,origin);
 // The flattened galaxy coordinate retains its original double precision;
 // sub-metre relative positions should remain in a common local frame.
 for(let i=0;i<3;i++)assert.ok(Math.abs(recovered[i]-local[i])<.01);
 assert.ok(Math.abs(metersPerLightYear/metersPerSystemUnit/units-1)<1e-15);
 const view={position:local,target:[0,0,0],near:.1,far:1e8,projection:'perspective',verticalFov:48};
 assert.deepEqual(systemGalaxyFrame(view,origin,800,600).position,absolute);
 assert.deepEqual(systemGalaxyFrame(view,origin,800,600,false).position,origin);
});
test('frame reuse is bound to exact origin and never aliases mutable input',()=>{
 const origin=[1,2,3],first=systemReference(origin);
 assert.equal(first.parent,galaxyReference);assert.equal(systemReference(origin),first);
 origin[0]=2;const next=systemReference(origin);assert.notEqual(first,next);
 assert.deepEqual(first.origin,[1,2,3]);assert.deepEqual(next.origin,[2,2,3]);
});
