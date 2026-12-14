import assert from 'node:assert/strict';
import { test } from 'node:test';
import { exclusionZone, interplanetaryGaps } from '../../src/orbital-stability.ts';

const planet = (a, massEarth = 1, eccentricity = 0) => ({
  massEarth, orbit: { semiMajorAxisAu: a, eccentricity },
});

test('exclusion grows with planet mass and radial eccentric excursion', () => {
  const earth = exclusionZone(planet(2), 1);
  const giant = exclusionZone(planet(2, 300), 1);
  const eccentric = exclusionZone(planet(2, 300, .2), 1);
  assert.ok(giant.inner < earth.inner && giant.outer > earth.outer);
  assert.ok(eccentric.inner < giant.inner && eccentric.outer > giant.outer);
});

test('screening sorts zones, rejects narrow or overlapping gaps and clips to bounds', () => {
  const planets = [planet(3), planet(1), planet(1.02, 300)];
  const gaps = interplanetaryGaps(planets, 1, { inner: 1.5, outer: 2.5 });
  assert.deepEqual(gaps, [{ inner: 1.5, outer: 2.5 }]);
  assert.deepEqual(gaps, interplanetaryGaps([...planets].reverse(), 1, { inner: 1.5, outer: 2.5 }));
  assert.deepEqual(interplanetaryGaps([planet(1, 300), planet(1.1, 300)], 1), []);
  assert.deepEqual(interplanetaryGaps([planet(1)], 1), []);
  assert.deepEqual(interplanetaryGaps([], 1), []);
  assert.deepEqual(interplanetaryGaps(planets, 1, { inner: 3, outer: 2 }), []);
});

test('Orion retains room between Vesper and Nereid without intersecting giant exclusion', () => {
  const planets = [planet(.74, .869, .027), planet(1.02, .406, .084),
    planet(2.3, 269, .048), planet(3.3, .158, .15)];
  const gaps = interplanetaryGaps(planets, .88);
  const gap = gaps.reduce((a,b) => b.outer-b.inner > a.outer-a.inner ? b : a);
  assert.ok(gap.inner > 1.10 && gap.inner < 1.3);
  assert.ok(gap.outer > 1.5 && gap.outer < 1.9);
});
