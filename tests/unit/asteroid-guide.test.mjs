import { FrameProjection } from '../../src/render-frame.ts';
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
  let generated = 0, points, field, now=0;
  const projection = new FrameProjection();
  const draw = () => {
    projection.prepare(camera);
    const { x, y } = renderer.getDrawingBufferSize(projection.viewport);
    projection.resize(camera, x, y);
    return layer.draw(renderer, camera, 0, 1, projection, now += 16);
  };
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
  assert.equal(draw(),true);
  assert.equal(generated,guideSampleGrowthLimit);
  assert.equal(points.geometry.drawRange.count,guideSampleGrowthLimit);
  assert.equal(points.geometry.attributes.style.getY(0),0);
  draw();
  assert.ok(points.geometry.attributes.style.getY(0)>0 && points.geometry.attributes.style.getY(0)<.37);
  let pending=true;
  for(let i=0;i<32&&pending;i++) pending=draw();
  assert.equal(pending,false);
  const count=points.geometry.drawRange.count;
  assert.ok(count>guideSampleGrowthLimit && count<=guideSampleBudget(800,800));
  assert.equal(field,undefined,'no solid band after capped allocation settles');
  assert.ok(Math.abs(points.geometry.attributes.style.getY(0)-.37)<1e-6);
  const prefix=Array.from(points.geometry.attributes.position.array.slice(0,12));
  const before=generated;
  draw();
  assert.equal(generated,before);
  // Reduce framebuffer budget without changing time or point LOD.
  renderer.getDrawingBufferSize=v=>v.set(400,400);
  draw();
  assert.equal(points.geometry.drawRange.count,count);
  assert.ok(points.geometry.attributes.style.getY(count-1)>0,'retiring points fade before removal');
  for(let i=0;i<20;i++) draw();
  assert.ok(points.geometry.drawRange.count<=guideSampleBudget(400,400));
  renderer.getDrawingBufferSize=v=>v.set(800,800);
  move(500*auInSceneUnits);
  draw();
  assert.equal(points,undefined);
  assert.ok(field);
  assert.equal(field.geometry.index.count,64*6);
  move(1e6*auInSceneUnits);
  draw();
  assert.equal(points,undefined);
  assert.equal(field,undefined);
  move(10*auInSceneUnits);
  draw();
  assert.deepEqual(Array.from(points.geometry.attributes.position.array.slice(0,12)),prefix);
  layer.clear();
});
