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


import {planetPassDefines} from '../../src/planet-shaders.ts';
test('atlas bake ignores composite-only shadow and projection changes but retains optical inputs',()=>{
 const defs=planetPassDefines([],false,true).bake;
 const u={perspective:{value:true},centerInView:{value:new Vector3(0,0,-10)},bodyRadius:{value:1},
   planetProjection:{value:new Matrix3()},planetInverseProjection:{value:new Matrix3()},planetViewportSize:{value:[1,1]},
   bodySunDirection:{value:[new Vector3(1,0,0)]},eclipseCount:{value:[0,0]},eclipseStar:{value:[1,2]},
   eclipseDisk:{value:[0,0,0,0]},ringBounds:{value:new Vector3()},ringTransmissionMap:{value:new Texture()},
   shadowPixelSize:{value:.01},sunDirection:{value:[new Vector3(1,0,0)]},scatteringAtlas:{value:new Texture()}};
 const key=transportInputKey(u,defs);
 u.planetProjection.value.elements[0]=2;u.planetInverseProjection.value.elements[0]=.5;u.planetViewportSize.value=[800,600];
 u.bodySunDirection.value[0].z=1;u.eclipseCount.value=[1,0];u.eclipseStar.value=[2,3];u.eclipseDisk.value=[1,2,3,4];
 u.ringBounds.value.y=2;u.ringTransmissionMap.value.needsUpdate=true;u.shadowPixelSize.value=.005;
 assert.equal(transportInputKey(u,defs),key);
 u.centerInView.value.z=-11;assert.notEqual(transportInputKey(u,defs),key);
 const next=transportInputKey(u,defs);u.sunDirection.value[0].y=1;assert.notEqual(transportInputKey(u,defs),next);
 const next2=transportInputKey(u,defs);u.scatteringAtlas.value.needsUpdate=true;assert.notEqual(transportInputKey(u,defs),next2);
});
test('clear solid atlas is body-spin independent; dynamic and gas media retain orientation',()=>{
 const clear=planetPassDefines([],false,true).bake,gas=planetPassDefines([],true,true).bake;
 const diffuse=planetPassDefines([],false,true,true).bake;
 const dynamic=planetPassDefines([{kind:'cloud'}],false,true).bake;
 const u={perspective:{value:false},bodyRadius:{value:1},centerInView:{value:new Vector3(0,0,-10)},
   viewToBody:{value:new Matrix3()},viewToMagnetic:{value:new Matrix3()},cloudRotation:{value:[1,0]},
   weatherMap:{value:new Texture()},diffuseAurora:{value:new Vector3()},atmosphereAtlasFrame:{value:new Matrix3()}};
 const variants=[clear,gas,diffuse,dynamic],keys=variants.map(d=>transportInputKey(u,d));
 u.viewToBody.value.elements[0]=.5;u.cloudRotation.value=[0,1];u.weatherMap.value.needsUpdate=true;
 for(let i=0;i<variants.length;i++){
   const next=transportInputKey(u,variants[i]);
   if(i===0)assert.equal(next,keys[i]);else assert.notEqual(next,keys[i]);
 }
 const before=transportInputKey(u,clear);
 u.centerInView.value.z=-100;u.bodyRadius.value=2;assert.equal(transportInputKey(u,clear),before);
 u.atmosphereAtlasFrame.value.elements[0]=.5;assert.notEqual(transportInputKey(u,clear),before);
});
