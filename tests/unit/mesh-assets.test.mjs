import test from 'node:test';
import assert from 'node:assert/strict';
import {Scene,PerspectiveCamera} from 'three';
import {decodeMeshAsset,MeshAssetRequests,meshAssetBytes} from '../../src/engine/streaming/mesh-assets.ts';
import {createLocalMeshLayer} from '../../src/engine/rendering/backends/webgl2/local-mesh-layer.ts';
const asset={kind:'asset',url:'/triangle.bin',vertexCount:3,indexCount:3,radiusMeters:2};
const buffer=()=>{const b=new ArrayBuffer(meshAssetBytes(asset)),d=new DataView(b);[0,0,0,1,0,0,0,1,0].forEach((v,i)=>d.setFloat32(i*4,v,true));[0,1,2].forEach((v,i)=>d.setUint32(36+i*4,v,true));return b;};
const data=()=>decodeMeshAsset(asset,buffer());
const tick=()=>new Promise(resolve=>setImmediate(resolve));
test('binary geometry validates payload size, indices and declared spatial bound',()=>{
 assert.deepEqual([...data().indices],[0,1,2]);
 assert.throws(()=>decodeMeshAsset(asset,new ArrayBuffer(4)),/length/);
 const bad=buffer();new DataView(bad).setUint32(36,3,true);
 assert.throws(()=>decodeMeshAsset(asset,bad),/index/);
 assert.throws(()=>decodeMeshAsset({...asset,radiusMeters:.5},buffer()),/bounds/);
});
test('cancelled requests never publish into a newer scene and retain the physical slot until settled',async()=>{
 const calls=[],requests=new MeshAssetRequests((a,signal)=>new Promise(resolve=>calls.push({signal,resolve})));
 requests.reconcile(new Map([['a',asset],['b',asset]]));await tick();
 assert.equal(calls.length,2);
 requests.reconcile(new Map([['c',asset]]));await tick();
 assert.equal(calls.length,2);assert.ok(calls.every(x=>x.signal.aborted));
 calls[0].resolve(data());await tick();
 requests.reconcile(new Map([['c',asset]]));await tick();assert.equal(calls.length,3);
 assert.equal(requests.has('a'),false);calls[2].resolve(data());await tick();
 assert.ok(requests.take('c'));assert.equal(requests.has('c'),false);
 requests.clear();calls[1].resolve(data());await tick();assert.equal(requests.has('b'),false);
});
test('real local mesh layer activates downloaded geometry using latest pose',async()=>{
 const scene=new Scene(),calls=[];let wakes=0;
 const layer=createLocalMeshLayer(scene,{value:1},{value:1},1024,()=>wakes++,(a,signal)=>new Promise(resolve=>calls.push({signal,resolve})));
 const camera=new PerspectiveCamera(50,1,1e-9,100);camera.updateMatrixWorld();
 const mesh={id:'ship',position:[0,0,0],offsetMeters:[0,0,-10],geometry:asset,
 material:{baseColor:[1,1,1],roughness:.5,metallic:0},streaming:{enterMeters:20,prefetchMeters:40,exitMeters:50}};
 layer.set([mesh]);layer.prepare(camera,[]);await tick();assert.equal(scene.children.length,0);
 layer.setPose('ship',{position:[0,0,0],offsetMeters:[0,0,-12]});calls[0].resolve(data());await tick();assert.equal(wakes,1);
 layer.prepare(camera,[]);assert.equal(scene.children.length,1);
 assert.equal(scene.children[0].geometry.index.count,3);assert.ok(scene.children[0].visible);
 layer.dispose();assert.equal(scene.children.length,0);
});

test('failed nearest asset does not block later requests and consumption wakes the planner',async()=>{
 const calls=[];let wakes=0;
 const requests=new MeshAssetRequests((a,signal)=>new Promise((resolve,reject)=>calls.push({signal,resolve,reject})),()=>wakes++);
 const wanted=new Map(['a','b','c','d'].map(id=>[id,asset]));
 requests.reconcile(wanted);await tick();
 calls[0].reject(new Error('fixture unavailable'));calls[1].resolve(data());await tick();
 assert.equal(wakes,2);
 requests.reconcile(wanted);await tick();assert.equal(calls.length,3);
 assert.ok(requests.take('b'));assert.equal(wakes,3);
 wanted.delete('b');requests.reconcile(wanted);await tick();assert.equal(calls.length,4);
 calls[2].resolve(data());calls[3].resolve(data());await tick();
 assert.ok(requests.take('c'));assert.ok(requests.take('d'));
 requests.clear();
});
