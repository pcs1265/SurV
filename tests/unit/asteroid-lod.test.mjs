import assert from 'node:assert/strict';
import { test } from 'node:test';
import { allocateVisibleSamples, guideSampleBudget, projectedAnnulusArea, sampleDemand, emergencyGuideSampleLimit } from '../../src/asteroid-lod.ts';
const allocate = (demand,budget) => {
  const counts = new Uint32Array(demand.length);
  allocateVisibleSamples(demand,budget,counts,new Float64Array(demand.length));
  return Array.from(counts);
};
test('variable budget respects actual demand without a mandatory minimum', () => {
  assert.deepEqual(allocate([],500),[]);
  assert.deepEqual(allocate([0,0],500),[0,0]);
  assert.deepEqual(allocate([.001,10],500),[0,10]);
  assert.deepEqual(allocate([400,100],100),[80,20]);
  assert.deepEqual(allocate([100,20],200),[100,20]);
  assert.ok(guideSampleBudget(640,480)<guideSampleBudget(1920,1080));
  assert.equal(guideSampleBudget(20000,20000),emergencyGuideSampleLimit);
});
test('projection grows with zoom, is bounded, and entirely behind camera is zero', () => {
  const area = d => projectedAnnulusArea(1,2,d,100,10000,true);
  assert.ok(area(10)<area(5));
  assert.equal(area(0),10000);
  assert.equal(area(-3),0);
  assert.ok(sampleDemand(1000000,1,2,1000)>sampleDemand(100000,1,2,1000));
  assert.equal(sampleDemand(3,1,2,1e12),3);
});
