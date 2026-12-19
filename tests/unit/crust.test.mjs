import test from 'node:test';
import assert from 'node:assert/strict';
import { crustAt } from '../../src/crust.ts';
import { physicalElevation, physicalSurfacePoint, prepareSurfaceSurvey, surfaceIceCoverage } from '../../src/physical-terrain.ts';
import { planets } from '../../src/planets.ts';
import { createTexture } from '../../src/terrain.ts';

const { physical: model, seed } = planets[0].appearance;

test('plate convergence raises cold ranges and extension lowers basins across seeds', () => {
  for (const key of [seed, 39, 108]) {
    const dormant = { ...model, activity: 0 };
    const active = { ...model, activity: 1 };
    let ranges = 0, rifts = 0;
    for (const { x, y, z, crust } of prepareSurfaceSurvey(key, 1500)) {
      const low = physicalElevation(dormant, key, x, y, z);
      const high = physicalElevation(active, key, x, y, z);
      if (high < low - .01) rifts++;
      if (low > .12 && crust.ridge > .1) {
        assert.ok(high > low);
        assert.ok(physicalSurfacePoint(active, key, x, y, z).temperature <
          physicalSurfacePoint(dormant, key, x, y, z).temperature);
        ranges++;
      }
      assert.ok(Math.abs(crustAt(key, x + 1e-9, y, z).displacement - crust.displacement) < 1e-5);
    }
    assert.ok(ranges > 0 && rifts > 0);
  }
  const sample = crustAt(seed, 0, 1, 0);
  assert.notDeepEqual(sample, crustAt(seed + 1, 0, 1, 0));
  assert.deepEqual(sample, crustAt(seed, 0, 1, 0));
});

test('polar sea ice survives summer, disappears with warming and reaches the surface texture', () => {
  const warm = { ...model, meanTemperatureK: model.meanTemperatureK + 48 };
  const texture = createTexture(planets[0].appearance, 64, 32);
  for (const y of [-1, 1]) {
    const point = physicalSurfacePoint(model, seed, 0, y, 0);
    assert.ok(point.temperature + point.seasonalAmplitude < 273.16);
    assert.ok(surfaceIceCoverage(model, point, .5).water > .95);
    assert.equal(surfaceIceCoverage(warm, physicalSurfacePoint(warm, seed, 0, y, 0), .5).water, 0);
    const offset = y > 0 ? 31 * 64 * 4 : 0;
    assert.ok(texture.slice(offset, offset + 3).every(channel => channel > 160));
  }
  const dry = planets[1].appearance;
  assert.equal(surfaceIceCoverage(dry.physical, physicalSurfacePoint(dry.physical, dry.seed, 0, 1, 0), .5).water, 0);
});

test('solid surface labels cannot switch terrain or mountain generators', () => {
  const a = planets[0].appearance;
  const pixels = createTexture(a, 64, 32);
  for (const terrain of ['rock', 'ice', 'desert'])
    assert.deepEqual(createTexture({ ...a, terrain }, 64, 32), pixels);
});

test('convergent belts avoid repeated steep crests across plate densities', () => {
  for (const [seed, count] of [[19,8], [39,22], [108,40], [571,16]]) {
    const slopes = [];
    for (let i = 0; i < 6000; i++) {
      const y = 2*(i+.5)/6000-1, radius = Math.sqrt(1-y*y), angle = i*2.39996;
      const ridge = a => crustAt(seed, radius*Math.cos(a), y, radius*Math.sin(a), count).ridge;
      if (ridge(angle) <= .1) continue;
      // Central difference per radian of arc, correcting for latitude.
      slopes.push(Math.abs(ridge(angle+.002)-ridge(angle-.002))/(.004*radius));
    }
    assert.ok(slopes.length > 500, 'uplift belts must still be present');
    slopes.sort((a,b) => a-b);
    assert.ok(slopes[Math.floor(.95*slopes.length)] < 7, 'excessive short-wave ridge relief');
  }
});
