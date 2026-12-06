import assert from 'node:assert/strict';
import test from 'node:test';
import { searchTargets } from '../../src/target-search.ts';

const targets = [
  { name: '아틀라스', description: '오리온 인근 행성', code: 'S001' },
  { name: '오리온 2', description: '쌍성계', code: 'S002' },
  { name: '오리온', description: '혼성 행성계', code: 'ORI' },
];
test('catalog search retains catalog order for empty input', () => {
  assert.equal(searchTargets(targets, '   '), targets);
});
test('catalog search prioritizes exact name and code without dropping description matches', () => {
  assert.deepEqual(searchTargets(targets, '오리온'), [targets[2], targets[1], targets[0]]);
  assert.deepEqual(searchTargets(targets, 'ＯＲＩ'), [targets[2]]);
});
test('multiple words match across searchable fields', () => {
  assert.deepEqual(searchTargets(targets, '오리온 쌍성계'), [targets[1]]);
  assert.deepEqual(searchTargets(targets, 'missing'), []);
});
