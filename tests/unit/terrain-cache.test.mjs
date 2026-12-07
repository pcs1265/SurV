import assert from 'node:assert/strict';
import test from 'node:test';
import { terrainCacheKey, validTerrain, loadOrCreateTerrain } from '../../src/terrain-cache.ts';
import { createGlobeTexture } from '../../src/terrain.ts';

test('terrain cache keys include all static inputs and resolution', () => {
  const p = { terrain: 'rock', seed: 17 };
  assert.equal(terrainCacheKey(p, 64), terrainCacheKey({ ...p, surfaceVariant: 0 }, 64));
  assert.notEqual(terrainCacheKey(p, 64), terrainCacheKey(p, 1024));
  assert.notEqual(terrainCacheKey(p, 64), terrainCacheKey({ ...p, seed: 18 }, 64));
  assert.notEqual(terrainCacheKey(p, 64), terrainCacheKey({ ...p, surfaceVariant: 1 }, 64));
});
test('cache fallback retains the exact terrain bytes without IndexedDB', async () => {
  for (const terrain of ['ocean', 'gas', 'rock']) {
    const p = { terrain, seed: 17 };
    const data = await loadOrCreateTerrain(p, 64);
    assert.ok(validTerrain(data, p, 64));
    assert.ok(!validTerrain(data, p, 128));
    assert.deepEqual(data, createGlobeTexture(p, 64));
  }
});
