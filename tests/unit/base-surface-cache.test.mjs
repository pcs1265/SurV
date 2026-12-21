import test from 'node:test';
import assert from 'node:assert/strict';
import { trimBaseSurfaces } from '../../src/startup-assets.ts';

const surface = bytes => ({ surface: new Uint8Array(bytes) });

test('recent base maps are retained within a byte budget and active assets stay pinned', () => {
  const maps = new Map([['older',surface(10)],['active',surface(10)],['recent',surface(10)]]);
  trimBaseSurfaces(maps,new Set(['active']),20);
  assert.deepEqual([...maps.keys()],['recent','active']);
  trimBaseSurfaces(maps,new Set(['active']),5);
  assert.deepEqual([...maps.keys()],['active']);
});

test('cube faces and liquid channels count against the base-map budget', () => {
  const maps = new Map([['cube',{faces:[new Uint16Array(3)],liquidFaces:[new Uint8Array(4)]}],
    ['active',surface(2)]]);
  trimBaseSurfaces(maps,new Set(['active']),11);
  assert.deepEqual([...maps.keys()],['active']);
});
