import test from 'node:test';
import assert from 'node:assert/strict';
import { atmosphereGrid, atmosphereAtlasCapacity } from '../../src/atmosphere-grid.ts';

test('atmosphere atlas preserves the integration grid while retaining storage through nearby sizes', () => {
  let width = 1, height = 1, changes = 0, grids = 0;
  let previous = '';
  for (let radius = 10; radius <= 300; radius++) {
    const { angular, disk, limb } = atmosphereGrid(radius, 1);
    const rows = disk + limb;
    const w = atmosphereAtlasCapacity(width, angular, 1536);
    const h = atmosphereAtlasCapacity(height, rows, 352);
    assert.ok(w >= angular && h >= rows);
    assert.ok(w <= 1536 && h <= 352);
    if (w !== width || h !== height) changes++;
    const key = angular + ':' + rows;
    if (key !== previous) grids++;
    previous = key;
    width = w;
    height = h;
  }
  assert.ok(changes < grids / 4);
});

test('atlas capacity shrinks after a large reduction without oscillating at the growth boundary', () => {
  assert.equal(atmosphereAtlasCapacity(256, 257, 1536), 512);
  assert.equal(atmosphereAtlasCapacity(512, 255, 1536), 512);
  assert.equal(atmosphereAtlasCapacity(512, 128, 1536), 128);
  assert.equal(atmosphereAtlasCapacity(128, 129, 1536), 256);
  assert.equal(atmosphereAtlasCapacity(1024, 1536, 1536), 1536);
});
