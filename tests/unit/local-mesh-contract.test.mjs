import test from 'node:test';
import assert from 'node:assert/strict';
import {PerspectiveCamera,OrthographicCamera,Vector3} from 'three';
import {relativeSystemPosition,windowDepth,viewZFromWindowDepth} from '../../src/engine/rendering/core/view-space.ts';
import {metersPerSystemUnit} from '../../src/engine/coordinates/space-reference.ts';
import {ownMeshPose,validateSceneMesh} from '../../src/engine/rendering/core/local-mesh.ts';
import {SceneInput} from '../../src/engine/rendering/core/scene-snapshot.ts';
const mesh={id:'ship',position:[1000000,0,0],geometry:{kind:'box',sizeMeters:[2,3,4]},material:{baseColor:[.5,.5,.5],roughness:.5,metallic:.2}};
test('camera-relative metre offset is retained even at large system anchors',()=>{
 const p=[1000000,0,0],r=relativeSystemPosition(p,p,[.01,2,0]);
 assert.equal(r[0]*metersPerSystemUnit,.01);
 assert.equal(r[1]*metersPerSystemUnit,2);
});
test('regular mesh depth agrees with WebGL projection and reconstructs view distance',()=>{
 for(const camera of [new PerspectiveCamera(45,1,.001,10000),new OrthographicCamera(-2,2,2,-2,.001,10000)]){
   for(const z of [-.002,-1,-100,-1000]){
     const projected=new Vector3(0,0,z).applyMatrix4(camera.projectionMatrix);
     const d=windowDepth(z,camera.projectionMatrix.elements);
     assert.ok(Math.abs(d-(projected.z*.5+.5))<1e-14);
     assert.ok(Math.abs(viewZFromWindowDepth(d,camera.projectionMatrix.elements)-z)<1e-5);
   }
 }
});
test('mesh descriptors and latest poses are owned and validated',()=>{
 validateSceneMesh(mesh);
 const source=structuredClone(mesh),input=new SceneInput({planets:[],meshes:[source]});
 source.geometry.sizeMeters[0]=999;assert.equal(input.world.meshes[0].geometry.sizeMeters[0],2);
 const pose={position:[2,3,4],offsetMeters:[.01,0,0],rotation:[0,0,0,2]};
 assert.ok(input.setMeshPose('ship',pose));pose.offsetMeters[0]=4;
 assert.equal(input.setMeshPose('ship',{position:[2,3,4],offsetMeters:[.01,0,0]}),undefined);
 input.applyMeshPoses((id,p)=>{assert.equal(id,'ship');assert.equal(p.offsetMeters[0],.01);});
 assert.throws(()=>ownMeshPose({position:[0,0,NaN]}),/Invalid/);
 assert.throws(()=>validateSceneMesh({...mesh,geometry:{kind:'triangles',positions:[0,0,0,1,0,0,0,1,0],indices:[0,1,3]}}),/Invalid/);
 assert.throws(()=>new SceneInput({planets:[{id:'ship',position:[0,0,0]}],meshes:[mesh]}),/Duplicate/);
});
