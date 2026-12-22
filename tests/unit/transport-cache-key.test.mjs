import test from 'node:test';
import assert from 'node:assert/strict';
import {transportInputKey} from '../../src/transport-cache-key.ts';
import {Matrix3,Vector3,Texture} from 'three';
test('transport key includes mutable optical vectors, arrays and texture revisions',()=>{
 const t=new Texture(),v=new Vector3(1,2,3),m=new Matrix3(),a=new Float32Array([1,2]);
 const u={sun:{value:v},transform:{value:m},radii:{value:a},weather:{value:t},radianceScale:{value:1},atmosphereLightAtlas:{value:new Texture()}};
 const k=transportInputKey(u);
 u.radianceScale.value=2;u.atmosphereLightAtlas.value.needsUpdate=true;
 assert.equal(transportInputKey(u),k);
 t.needsUpdate=true;assert.notEqual(transportInputKey(u),k);
 const next=transportInputKey(u);v.x++;assert.notEqual(transportInputKey(u),next);
 const third=transportInputKey(u);a[0]=3;assert.notEqual(transportInputKey(u),third);
});
test('unsupported inputs conservatively disable cache reuse',()=>{
 assert.equal(transportInputKey({unexpected:{value:{}}}),undefined);
 assert.equal(transportInputKey({invalid:{value:NaN}}),undefined);
});


import {atmosphereAtlasBakeShader} from '../../src/planet-shaders.ts';
test('solid surface changes do not invalidate a transport bake that cannot sample them',()=>{
 const surfaceOnly=['surfaceTerrain','liquidMask','hasLiquid','liquidOptics','thermalPower',
   'terrainHorizonA','terrainHorizonB','terrainHorizonReady','terrainPagesReady','terrainPageAtlas',
   'terrainPageTable','terrainBaseFaceSize','terrainPageLiquidAtlas','terrainPagesHaveLiquid'];
 const gas=new Texture(),weather=new Texture();
 const uniforms={terrain:{value:gas},weatherMap:{value:weather},centerInView:{value:new Vector3(0,0,-10)}};
 for(const name of surfaceOnly){
   // Detect a future shader change that introduces a real dependency.
   assert.doesNotMatch(atmosphereAtlasBakeShader,new RegExp('\\b'+name+'\\b'));
   uniforms[name]={value:new Texture()};
 }
 const before=transportInputKey(uniforms);
 for(const name of surfaceOnly){uniforms[name].value.needsUpdate=true;uniforms[name].value=new Texture();}
 assert.equal(transportInputKey(uniforms),before);
 gas.needsUpdate=true;assert.notEqual(transportInputKey(uniforms),before);
 const gasUpdated=transportInputKey(uniforms);
 weather.needsUpdate=true;assert.notEqual(transportInputKey(uniforms),gasUpdated);
 const weatherUpdated=transportInputKey(uniforms);
 uniforms.centerInView.value.z=-11;assert.notEqual(transportInputKey(uniforms),weatherUpdated);
});
