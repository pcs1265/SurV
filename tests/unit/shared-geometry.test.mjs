import test from 'node:test';
import assert from 'node:assert/strict';
import {Scene,PerspectiveCamera} from 'three';
import {SharedGeometry,geometryKey} from '../../src/engine/rendering/resources/shared-geometry.ts';
import {createLocalMeshLayer} from '../../src/engine/rendering/backends/webgl2/local-mesh-layer.ts';
test('shared buffers upload once and dispose only after final reference',()=>{
 const cache=new SharedGeometry(),key='box';let released=0,uploads=0;
 const a=cache.acquire(key,()=>({dispose(){released++}}));
 assert.equal(cache.acquire(key,()=>{throw Error('duplicate creation')}),a);
 assert.throws(()=>cache.upload(key,()=>{throw Error('upload failed')}),/upload failed/);
 cache.upload(key,()=>uploads++);cache.upload(key,()=>uploads++);
 assert.equal(uploads,1);cache.release(key);assert.equal(released,0);
 cache.release(key);assert.equal(released,1);assert.equal(cache.count,0);
 assert.throws(()=>cache.release(key),/Unbalanced/);
});
test('identical primitive geometries share while instance uniforms remain independent',()=>{
 const scene=new Scene(),uploads=[];
 const layer=createLocalMeshLayer(scene,{value:1},{value:1},8192,()=>{},undefined,g=>uploads.push(g));
 const camera=new PerspectiveCamera(50,1,1e-9,100);camera.updateMatrixWorld();
 const mesh={id:'a',position:[0,0,0],offsetMeters:[0,0,-30],geometry:{kind:'box',sizeMeters:[1,1,1]},
 material:{baseColor:[1,1,1],roughness:.5,metallic:0},streaming:{enterMeters:10,prefetchMeters:40,exitMeters:50}};
 layer.set([mesh,{...mesh,id:'b',geometry:{...mesh.geometry},offsetMeters:[0,0,-35]}]);
 layer.prepare(camera,[]);layer.streamingTask().run();layer.streamingTask().run();
 const [a,b]=scene.children;
 assert.equal(a.geometry,b.geometry);assert.notEqual(a.material,b.material);
 assert.notEqual(a.material.uniforms.centerInView,b.material.uniforms.centerInView);
 assert.equal(layer.residentGeometryCount,1);assert.equal(uploads.length,1);
 let disposed=0;a.geometry.addEventListener('dispose',()=>disposed++);
 layer.setPose('a',{position:[0,0,0],offsetMeters:[0,0,-100]});
 layer.prepare(camera,[]);assert.equal(disposed,0);assert.equal(scene.children.length,1);
 layer.dispose();assert.equal(disposed,1);
});
test('external keys include exact shape metadata and inline data use identity',()=>{
 const asset={kind:'asset',url:'/a.bin',vertexCount:3,indexCount:3,radiusMeters:1};
 assert.equal(geometryKey(asset),geometryKey({...asset}));
 assert.notEqual(geometryKey(asset),geometryKey({...asset,radiusMeters:2}));
 const tri={kind:'triangles',positions:[0,0,0],indices:[0]};
 assert.notEqual(geometryKey(tri),geometryKey({...tri}));
});
