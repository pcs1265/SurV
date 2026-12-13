import assert from 'node:assert/strict';
import { test } from 'node:test';
import { atmosphereGrid } from '../../src/atmosphere-grid.ts';

test('atmospheric sampling follows rendered pixels up to each quality budget', () => {
  for (const [quality, maximum] of [[.55, 288], [.82, 576], [1, 768]]) {
    assert.deepEqual(atmosphereGrid(0, quality), { angular: 8, disk: 4, limb: 4 });
    const small = atmosphereGrid(60, quality);
    const large = atmosphereGrid(120, quality);
    assert.ok(Math.abs(large.angular - 2 * small.angular) <= 8);
    assert.equal(large.disk, large.angular / 4);
    assert.equal(atmosphereGrid(4000, quality).angular, maximum);
  }
  assert.ok(2 * Math.PI * 100 / atmosphereGrid(100, .82).angular < 2);
});
