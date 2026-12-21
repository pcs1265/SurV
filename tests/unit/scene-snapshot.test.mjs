import test from 'node:test';
import assert from 'node:assert/strict';
import {SceneInput,extractGalaxySnapshot} from '../../src/engine/rendering/core/scene-snapshot.ts';
test('scene extraction owns nested physical descriptors and preserves analytic functions',()=>{
 const orbit=()=>[1,2,3],profile=new Float64Array([0,.5,1]);
 const world={planets:[{id:'a',position:[1,2,3],radius:1,appearance:{terrain:'rock',seed:7}}],
 lights:[{position:[0,0,0],color:[1,1,1],radius:2,irradiance:1,positionAt:orbit}],
 minors:{groups:[{profile}],targets:[]}};
 const input=new SceneInput(world);
 world.planets[0].position[0]=99;world.planets[0].appearance.seed=42;profile[1]=0;
 assert.equal(input.world.planets[0].position[0],1);
 assert.equal(input.world.planets[0].appearance.seed,7);
 assert.equal(input.world.minors.groups[0].profile[1],.5);
 assert.equal(input.world.lights[0].positionAt,orbit);
 assert.ok(Object.isFrozen(input.world.planets[0].appearance));
});
test('pending and restored scene transforms use the latest owned positions',()=>{
 const input=new SceneInput({planets:[{id:'a',position:[1,2,3]}]});
 assert.equal(input.setPosition('unknown',[0,0,0]),false);
 const pose=[4,5,6];assert.equal(input.setPosition('a',pose),true);pose[0]=0;
 assert.equal(input.setPosition('a',[4,5,6]),false);
 for(let i=0;i<2;i++){const result=[];input.applyPositions((id,p)=>result.push([id,p]));assert.deepEqual(result,[['a',[4,5,6]]]);}
 assert.deepEqual(input.world.planets[0].position,[1,2,3]);
});
test('galactic camera snapshots do not alias caller position or projection',()=>{
 const frame={width:800,height:600,position:[1,2,3],forward:[0,0,-1],up:[0,1,0],verticalFov:48,center:[.5,.5]};
 const copy=extractGalaxySnapshot(frame);frame.position[0]=7;frame.center[0]=0;
 assert.equal(copy.position[0],1);assert.equal(copy.center[0],.5);
 assert.ok(Object.isFrozen(copy.forward));
});
