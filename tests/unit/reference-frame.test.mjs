import test from 'node:test';
import assert from 'node:assert/strict';
import {createReferenceFrame,transformPoint,convertDistance} from '../../src/engine/coordinates/reference-frame.ts';
import {extractCameraSnapshot} from '../../src/engine/rendering/core/camera-snapshot.ts';

test('centimetre precision survives a common galactic and stellar ancestor',()=>{
 const galaxy=createReferenceFrame('galaxy',9.4607304725808e15);
 const system=createReferenceFrame('system',6.371e6,galaxy,[30000,20000,10000]);
 const planet=createReferenceFrame('planet',1000,system,[10000,0,0]);
 const site=createReferenceFrame('site',1,planet,[0,6371,0]);
 const ship=createReferenceFrame('ship',1,site,[12,3,4]);
 assert.deepEqual(transformPoint([.01,.02,.03],ship,site),[12.01,3.02,4.03]);
 const cabin=createReferenceFrame('cabin',.01,ship,[0,0,0]);
 assert.deepEqual(transformPoint([1,2,3],cabin,ship),[.01,.02,.03]);
 assert.equal(convertDistance(1,1000,1),1000);
});
test('relative transform supports rotated axes, siblings and round trip',()=>{
 const root=createReferenceFrame('root',1);
 const a=createReferenceFrame('a',1,root,[5,0,0],[0,0,Math.SQRT1_2,Math.SQRT1_2]);
 const b=createReferenceFrame('b',2,root,[5,2,0]);
 const q=transformPoint([2,0,0],a,b);
 assert.ok(Math.hypot(...q)<1e-12);
 const back=transformPoint(q,b,a);
 assert.ok(Math.hypot(back[0]-2,back[1],back[2])<1e-12);
 assert.throws(()=>transformPoint([0,0,0],a,createReferenceFrame('other',1)),/Disconnected/);
 assert.throws(()=>createReferenceFrame('invalid',0),/Invalid/);
});
test('camera extraction is immutable and independent of controller mutations',()=>{
 const input={position:[1,2,3],target:[0,0,0],projection:'perspective',near:.1,far:100,verticalFov:48,center:[.5,.5]};
 const snapshot=extractCameraSnapshot(input);
 input.position[0]=9;input.center[0]=0;
 assert.equal(snapshot.position[0],1);assert.equal(snapshot.center[0],.5);
 assert.throws(()=>{snapshot.position[0]=2;},TypeError);
 const orthographic=extractCameraSnapshot({...input,projection:'orthographic',bounds:{left:-1,right:1,top:1,bottom:-1}});
 assert.ok(Object.isFrozen(orthographic.bounds));
});
