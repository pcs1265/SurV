import test from 'node:test';
import assert from 'node:assert/strict';
import {Scene,PerspectiveCamera} from 'three';
import {planLocalResidency,residencyDistance,validateResidencyRange} from '../../src/engine/streaming/local-residency.ts';
import {createLocalMeshLayer} from '../../src/engine/rendering/backends/webgl2/local-mesh-layer.ts';
import {metersPerSystemUnit} from '../../src/engine/coordinates/space-reference.ts';

const origin=[1e6,0,0],range={enterMeters:100,exitMeters:150};
const candidate=(id,offset,resident=false)=>({id,position:origin,offsetMeters:[offset,0,0],radiusMeters:0,range,resident});
test('proximity policy has hysteresis, deterministic nearest priority and bounded activation',()=>{
 const items=[candidate('far',160,true),candidate('hold',125,true),candidate('not-yet',125),candidate('b',20),candidate('a',20),candidate('near',1)];
 assert.deepEqual(planLocalResidency(items,origin,2),{evict:['far'],activate:['near','a'],pending:true});
 assert.equal(residencyDistance(candidate('cm',.01),origin),.01);
 assert.throws(()=>validateResidencyRange({enterMeters:100,exitMeters:100}),/Invalid/);
});
test('actual mesh residency streams in batches, retains poses while evicted and preserves pinned objects',()=>{
 const scene=new Scene(),layer=createLocalMeshLayer(scene,{value:1},{value:1});
 const camera=new PerspectiveCamera(50,1,1e-9,100);
 camera.position.set(...origin);camera.updateMatrixWorld();
 const mesh={id:'pinned',position:origin,offsetMeters:[0,0,-10],geometry:{kind:'box',sizeMeters:[1,1,1]},material:{baseColor:[.5,.5,.5],roughness:.5,metallic:0}};
 layer.set([mesh,...Array.from({length:6},(_,i)=>({...mesh,id:'cell'+i,streaming:range,offsetMeters:[0,0,-10-i]}))]);
 assert.equal(scene.children.length,1);
 assert.equal(layer.prepare(camera,[]),true);assert.equal(scene.children.length,5);
 assert.equal(layer.prepare(camera,[]),false);assert.equal(scene.children.length,7);
 camera.position.x+=300/metersPerSystemUnit;camera.updateMatrixWorld();
 layer.prepare(camera,[]);assert.equal(scene.children.length,1);
 layer.setPose('cell0',{position:origin,offsetMeters:[300,0,-10]});
 layer.prepare(camera,[]);assert.equal(scene.children.length,2);
 assert.ok(scene.children.find(m=>m.name==='cell0'));
 layer.dispose();assert.equal(scene.children.length,0);
});
