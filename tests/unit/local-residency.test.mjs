import test from 'node:test';
import assert from 'node:assert/strict';
import {Scene,PerspectiveCamera} from 'three';
import {planLocalResidency,planLocalPrefetch,residencyDistance,validateResidencyRange} from '../../src/engine/streaming/local-residency.ts';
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

test('prefetch does not activate an entity and stale tasks cannot resurrect resources',()=>{
 const scene=new Scene(),layer=createLocalMeshLayer(scene,{value:1},{value:1});
 const camera=new PerspectiveCamera(50,1,1e-9,100);
 const policy={enterMeters:20,prefetchMeters:40,exitMeters:50};
 const mesh={id:'ship',position:origin,offsetMeters:[0,0,-100],geometry:{kind:'box',sizeMeters:[2,2,2]},material:{baseColor:[1,1,1],roughness:.5,metallic:0},streaming:policy};
 const move=z=>{camera.position.set(origin[0],0,z/metersPerSystemUnit);camera.updateMatrixWorld();layer.prepare(camera,[]);};
 layer.set([mesh]);move(0);assert.equal(scene.children.length,0);
 move(-65);const stale=layer.streamingTask();assert.ok(stale);
 move(0);stale.run();assert.equal(scene.children.length,0);
 move(-65);layer.streamingTask().run();assert.equal(scene.children.length,1);assert.equal(scene.children[0].visible,false);
 move(-65);assert.equal(scene.children[0].visible,false);
 const asset=scene.children[0];move(-85);assert.equal(scene.children[0],asset);assert.equal(asset.visible,true);
 move(-65);assert.equal(asset.visible,true);
 move(0);assert.equal(scene.children.length,0);
 move(-65);const previous=layer.streamingTask();layer.set([mesh]);move(-65);previous.run();assert.equal(scene.children.length,0);
 layer.dispose();
});
test('prefetch selects nearest and retains staged geometry through exit hysteresis',()=>{
 const policy={enterMeters:10,prefetchMeters:30,exitMeters:40};
 const items=[{...candidate('far',50),range:policy},{...candidate('b',20),range:policy},{...candidate('a',15),range:policy}];
 assert.deepEqual(planLocalPrefetch(items,origin,new Set(['far'])),{evict:['far'],next:'a'});
 assert.throws(()=>validateResidencyRange({...policy,prefetchMeters:41}),/Invalid/);
});

test('resource-only frames drain staged work without re-extracting the scene, within the staging cap',()=>{
 const scene=new Scene(),layer=createLocalMeshLayer(scene,{value:1},{value:1});
 const camera=new PerspectiveCamera(50,1,1e-9,100);camera.position.set(...origin);camera.updateMatrixWorld();
 const mesh={id:'cell',position:origin,offsetMeters:[0,0,-30],geometry:{kind:'box',sizeMeters:[1,1,1]},
 material:{baseColor:[1,1,1],roughness:.5,metallic:0},streaming:{enterMeters:10,prefetchMeters:40,exitMeters:50}};
 layer.set(Array.from({length:12},(_,i)=>({...mesh,id:'cell'+i})));
 assert.equal(layer.prepare(camera,[]),false);
 const first=layer.streamingTask();first.run();first.run();assert.equal(scene.children.length,1);
 for(let i=1;i<8;i++)layer.streamingTask().run();
 assert.equal(scene.children.length,8);assert.ok(scene.children.every(m=>!m.visible));assert.equal(layer.streamingTask(),undefined);
 camera.position.z=100/metersPerSystemUnit;camera.updateMatrixWorld();layer.prepare(camera,[]);
 assert.equal(scene.children.length,0);
 layer.dispose();
});
