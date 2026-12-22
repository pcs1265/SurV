import test from 'node:test';
import assert from 'node:assert/strict';
import {Group,Matrix3,Matrix4,Quaternion,ShaderMaterial,Vector3} from 'three';
import {createTerrainPatchLayer,terrainPatchCenter,terrainPatchGeometry} from '../../src/engine/rendering/backends/webgl2/terrain-patch-layer.ts';
import {metersPerSystemUnit} from '../../src/engine/coordinates/space-reference.ts';
test('metric patch origin follows body rotation before conversion to GPU view coordinates',()=>{
 const rotation=new Matrix3().setFromMatrix4(new Matrix4().makeRotationFromQuaternion(new Quaternion().setFromAxisAngle(new Vector3(0,1,0),Math.PI/2))).transpose();
 const center=new Vector3(0,0,2);
 const anchor=[metersPerSystemUnit,0,0];
 assert.ok(terrainPatchCenter(anchor,center,rotation).distanceTo(new Vector3(0,0,1))<1e-12);
});
test('patch layer owns material lifetime but not cached shared geometry',()=>{
 const group=new Group(),base=new ShaderMaterial({defines:{VIRTUAL_TERRAIN_COLOR:1}});
 const optics={bodyRadius:{value:1},centerInView:{value:new Vector3(0,0,-2)},viewToBody:{value:new Matrix3()}};
 const geometry=terrainPatchGeometry({anchorMeters:[0,0,metersPerSystemUnit],positions:new Float32Array([0,0,0,1,0,0,0,1,0]),indices:new Uint32Array([0,1,2])});
 const patch={id:{face:0,level:4,x:0,y:0},anchorMeters:[0,0,metersPerSystemUnit],geometry,segments:1};
 const layer=createTerrainPatchLayer(group,optics,base);layer.set([patch]);
 assert.equal(group.children.length,1);
 const mesh=group.children[0];assert.equal(mesh.geometry,geometry);
 assert.equal(mesh.material.uniforms.patchCenterInView.value.z,-1);
 assert.equal(mesh.material.defines.TERRAIN_PATCH,1);
 let released=0,disposed=0;mesh.material.addEventListener('dispose',()=>released++);geometry.addEventListener('dispose',()=>disposed++);
 optics.centerInView.value.z=-3;layer.set([patch]);assert.equal(group.children[0],mesh);assert.equal(mesh.material.uniforms.patchCenterInView.value.z,-2);
 layer.clear();assert.equal(group.children.length,0);assert.equal(released,1);assert.equal(disposed,0);
 geometry.dispose();base.dispose();
});
