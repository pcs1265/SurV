import test from 'node:test';
import assert from 'node:assert/strict';
import {Scene,PerspectiveCamera,BoxGeometry} from 'three';
import {createGeometryUploader} from '../../src/engine/rendering/backends/webgl2/geometry-upload.ts';
import {createLocalMeshLayer} from '../../src/engine/rendering/backends/webgl2/local-mesh-layer.ts';
test('isolated upload restores capture target, cube face, mip and auto-clear even on failure',()=>{
 const capture={},geometry=new BoxGeometry(),calls=[];
 let current=capture,fail=false;
 const renderer={autoClear:true,getRenderTarget:()=>current,getActiveCubeFace:()=>2,getActiveMipmapLevel:()=>1,
 setRenderTarget(target,face,mip){current=target;calls.push([target,face,mip]);},
 render(scene){assert.equal(scene.children[0].geometry,geometry);assert.equal(this.autoClear,false);
 assert.equal(current.width,1);assert.equal(current.height,1);if(fail)throw Error('driver');}};
 const uploader=createGeometryUploader(renderer);
 uploader.upload(geometry);assert.equal(current,capture);assert.equal(renderer.autoClear,true);
 assert.deepEqual(calls.at(-1),[capture,2,1]);
 fail=true;assert.throws(()=>uploader.upload(geometry),/driver/);
 assert.equal(current,capture);assert.equal(renderer.autoClear,true);uploader.dispose();geometry.dispose();
});
test('staging dispatch uploads exactly once, never during capture or stale task',()=>{
 const scene=new Scene(),uploads=[];
 const layer=createLocalMeshLayer(scene,{value:1},{value:1},1024,()=>{},undefined,g=>uploads.push(g));
 const camera=new PerspectiveCamera(50,1,1e-9,100);camera.updateMatrixWorld();
 const mesh={id:'prefetch',position:[0,0,0],offsetMeters:[0,0,-30],geometry:{kind:'box',sizeMeters:[1,1,1]},
 material:{baseColor:[1,1,1],roughness:.5,metallic:0},streaming:{enterMeters:10,prefetchMeters:40,exitMeters:50}};
 layer.set([mesh]);layer.prepare(camera,[]);assert.equal(uploads.length,0);
 const old=layer.streamingTask();layer.prepare(camera,[]);old.run();assert.equal(uploads.length,0);
 const task=layer.streamingTask();task.run();task.run();assert.equal(uploads.length,1);
 assert.equal(scene.children[0].geometry,uploads[0]);assert.equal(scene.children[0].visible,false);
 layer.setPose('prefetch',{position:[0,0,0],offsetMeters:[0,0,-5]});
 layer.prepare(camera,[]);assert.equal(uploads.length,1);assert.equal(scene.children[0].visible,true);
 layer.dispose();
});
