import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Scene, PerspectiveCamera } from 'three';
import { createMinorLayer } from '../../src/minor-layer.ts';
import { auInSceneUnits } from '../../src/stellar-system.ts';
import { guideSampleBudget, guideSampleGrowthLimit } from '../../src/asteroid-lod.ts';

test('guide grows lazily, reuses deterministic prefixes, and shrinks with projection at fixed time', () => {
  const scene = new Scene();
  const layer = createMinorLayer(scene, {value:1}, {value:1});
  const camera = new PerspectiveCamera(50,1,1,1e13);
  const centerAt = () => [0,0,0];
  let generated = 0, points, field;
  const annulus = {
    axis: 1.5, width: .5, profile: {population:1e9,inner:1,step:.5,cdf:new Float64Array([0,4e8,1e9])},
    sampleAt(i) {
      generated++;
      return {basis:[[100+i,0,0],[0,0,100+i]],period:100,eccentricity:0,phase:0};
    },
  };
  const renderer = {
    getDrawingBufferSize(v) { return v.set(800,800); },
    getPixelRatio() { return 1; },
    render(guide) { points = guide.children.find(child=>child.visible&&child.isPoints);
      field = guide.children.find(child=>child.visible&&child.isMesh); },
  };
  const move = z => {
    camera.position.set(0,0,z);
    camera.lookAt(0,0,0);
    camera.updateMatrixWorld(true);
  };
  layer.set({targets:[],groups:[{host:'barycenter',centerAt,annuli:[annulus],planeBasis:[[1,0,0],[0,0,1]],tailAxis:0}]});
  assert.equal(generated,0);
  move(10*auInSceneUnits);
  assert.equal(layer.draw(renderer,camera,0,1),true);
  assert.equal(generated,guideSampleGrowthLimit);
  assert.equal(points.geometry.drawRange.count,guideSampleGrowthLimit);
  let pending=true;
  for(let i=0;i<32&&pending;i++) pending=layer.draw(renderer,camera,0,1);
  assert.equal(pending,false);
  const count=points.geometry.drawRange.count;
  assert.ok(count>guideSampleGrowthLimit && count<=guideSampleBudget(800,800));
  const prefix=Array.from(points.geometry.attributes.position.array.slice(0,12));
  const before=generated;
  layer.draw(renderer,camera,0,1);
  assert.equal(generated,before);
  move(500*auInSceneUnits);
  layer.draw(renderer,camera,0,1);
  assert.equal(points,undefined);
  assert.ok(field);
  assert.equal(field.geometry.index.count,64*6);
  move(1e6*auInSceneUnits);
  layer.draw(renderer,camera,0,1);
  assert.equal(points,undefined);
  assert.equal(field,undefined);
  move(10*auInSceneUnits);
  layer.draw(renderer,camera,0,1);
  assert.deepEqual(Array.from(points.geometry.attributes.position.array.slice(0,12)),prefix);
  layer.clear();
});
