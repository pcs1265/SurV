import assert from 'node:assert/strict';
import { test } from 'node:test';
import { densityGuideRow, createAsteroidDensityField } from '../../src/asteroid-density-field.ts';
import { pointGuideBlend, fieldGuideBlend, guideFadeStep, approachGuideFade, guidePointOpacity } from '../../src/asteroid-lod.ts';

test('number-density atlas uses annular area and preserves depleted bins',()=>{
  const profile={inner:1,step:1,cdf:new Float64Array([0,1e6,1e6,2e6])};
  const row=densityGuideRow(profile);
  assert.ok(row[0]>row[2] && row[2]>0);
  assert.equal(row[1],0);
  const equal={inner:1,step:1,cdf:new Float64Array([0,3e6,8e6,15e6])};
  const flat=densityGuideRow(equal);
  assert.equal(flat[0],flat[1]);
  assert.equal(flat[1],flat[2]);
});

test('continuous guide blends monotonically with projected width and readiness',()=>{
  const blend=d=>pointGuideBlend(1,2,100,d,100,true);
  assert.equal(blend(100),0);
  assert.equal(blend(1),1);
  assert.ok(blend(10)>0 && blend(10)<1);
  assert.equal(fieldGuideBlend(.1,0,0,0),0);
  assert.equal(fieldGuideBlend(100,0,100,1),.08);
  assert.equal(fieldGuideBlend(100,50,100,1),.04);
  assert.equal(fieldGuideBlend(100,100,100,1),0);
});

test('annuli share a single indexed field mesh and texture with per-ring fade',()=>{
  const profile={inner:1,step:.5,cdf:new Float64Array([0,1e6,2e6])};
  const annuli=[{axis:1.5,width:.5,profile},{axis:3.5,width:.5,profile:{...profile,inner:3}}];
  const field=createAsteroidDensityField(annuli,[[1,0,0],[0,0,1]]);
  assert.equal(field.mesh.geometry.index.count,2*64*6);
  assert.equal(field.mesh.material.uniforms.profile.value.image.height,2);
  field.setWeight(0,.4);
  field.setWeight(1,.8);
  const weights=field.mesh.geometry.attributes.weight.array;
  assert.ok(Math.abs(weights[0]-.4)<1e-7 && Math.abs(weights[weights.length-1]-.8)<1e-7);
  let disposed=0;
  field.mesh.geometry.addEventListener('dispose',()=>disposed++);
  field.mesh.material.addEventListener('dispose',()=>disposed++);
  field.mesh.material.uniforms.profile.value.addEventListener('dispose',()=>disposed++);
  field.dispose();
  assert.equal(disposed,3);
});

test('point opacity ramps on wall time and reverses without a discontinuity',()=>{
  assert.equal(guideFadeStep(NaN,100),0);
  assert.equal(guideFadeStep(100,500),50/240);
  const step=guideFadeStep(100,116);
  let fade=approachGuideFade(0,true,step);
  assert.ok(guidePointOpacity(fade)>0&&guidePointOpacity(fade)<.1);
  fade=approachGuideFade(fade,false,step);
  assert.equal(fade,0);
  assert.equal(guidePointOpacity(1),1);
});
test('dense profiles retain relative contrast and share a reference across annuli',()=>{
  const profile={inner:1,step:1,cdf:new Float64Array([0,3e9,3e9+5e8])};
  const row=densityGuideRow(profile);
  assert.ok(row[0]>row[1]*3);
  assert.ok(densityGuideRow(profile,1e12)[0]<row[0]);
});
