import test from 'node:test';
import assert from 'node:assert/strict';
import {Scene,PerspectiveCamera} from 'three';
import {StagingBudget,meshGeometryBytes} from '../../src/engine/rendering/resources/mesh-budget.ts';
import {createLocalMeshLayer} from '../../src/engine/rendering/backends/webgl2/local-mesh-layer.ts';
test('staging budget counts bytes and count, releases without double accounting',()=>{
 const b=new StagingBudget(100,2);
 assert.equal(b.reserve('a',70),true);assert.equal(b.reserve('a',10),false);
 assert.equal(b.reserve('large',40),false);assert.equal(b.reserve('b',10),true);
 assert.equal(b.reserve('c',1),false);assert.equal(b.bytes,80);
 b.release('a');b.release('a');assert.equal(b.bytes,10);
 b.clear();assert.equal(b.count,0);assert.equal(b.bytes,0);
});
test('prefetch skips oversized geometry, and activation frees staging reservation without losing the object',()=>{
 const scene=new Scene(),box={kind:'box',sizeMeters:[1,1,1]},sphere={kind:'sphere',radiusMeters:1};
 const budget=meshGeometryBytes(box),layer=createLocalMeshLayer(scene,{value:1},{value:1},budget);
 const camera=new PerspectiveCamera(50,1,1e-9,100);camera.updateMatrixWorld();
 const mesh={id:'a',position:[0,0,0],offsetMeters:[0,0,-25],geometry:sphere,
 material:{baseColor:[1,1,1],roughness:.5,metallic:0},streaming:{enterMeters:10,prefetchMeters:40,exitMeters:50}};
 layer.set([mesh,{...mesh,id:'b',geometry:box,offsetMeters:[0,0,-30]},{...mesh,id:'c',geometry:box,offsetMeters:[0,0,-35]}]);
 layer.prepare(camera,[]);layer.streamingTask().run();
 assert.equal(scene.children.length,1);assert.equal(scene.children[0].name,'b');
 assert.equal(layer.stagedGeometryBytes,budget);assert.equal(layer.streamingTask(),undefined);
 layer.setPose('b',{position:[0,0,0],offsetMeters:[0,0,-5]});
 layer.prepare(camera,[]);assert.equal(layer.stagedGeometryBytes,0);assert.equal(scene.children.length,1);
 layer.streamingTask().run();assert.equal(scene.children.length,2);assert.equal(layer.stagedGeometryBytes,budget);
 layer.dispose();assert.equal(layer.stagedGeometryBytes,0);
});
