import test from 'node:test';
import assert from 'node:assert/strict';
import { samplePlanetBulk, derivePlanetEnvironment, surfacePhase, saturationBar } from '../../src/planet-formation.ts';
import { seededRandom, systems, orionSystem } from '../../src/galaxy.ts';
import { createTexture, createGlobeTexture } from '../../src/terrain.ts';
import { terrainCacheKey, validTerrain } from '../../src/terrain-cache.ts';
import { planetAppearance } from '../../src/planets.ts';

test('pure substance phase boundaries constrain surface liquids', () => {
  assert.equal(surfacePhase('water', 260, 1), 'solid');
  assert.equal(surfacePhase('water', 300, 1), 'liquid');
  assert.equal(surfacePhase('water', 300, .001), 'vapor');
  assert.equal(surfacePhase('water', 650, 300), 'vapor');
  assert.equal(surfacePhase('methane', 100, 2), 'liquid');
  assert.equal(surfacePhase('carbonDioxide', 230, 1), 'vapor');
  assert.ok(Math.abs(saturationBar('water', 273.16) - .0061166) < 1e-10);
});

test('formation is deterministic; climate is independently derived from final orbit', () => {
  const a = samplePlanetBulk(seededRandom(42), 1, 1.4);
  assert.deepEqual(a, samplePlanetBulk(seededRandom(42), 1, 1.4));
  const hot = derivePlanetEnvironment(a, 1, .25, 42, 25);
  const cold = derivePlanetEnvironment(a, 1, 8, 42, 25);
  assert.ok(hot.temperatureC > cold.temperatureC);
  assert.notDeepEqual(hot.appearance.physical, cold.appearance.physical);
  assert.notEqual(terrainCacheKey(hot.appearance, 64), terrainCacheKey(cold.appearance, 64));
});

test('generated catalog has finite physical inputs, normalized atmospheres and diverse materials', () => {
  const labels = new Set(), masses = new Set();
  let gas = 0, solid = 0;
  for (const system of systems) {
    if (system === orionSystem) continue;
    for (const planet of system.planets) {
      assert.ok(planet.bulk && planet.appearance.physical);
      assert.ok(planet.massEarth > 0 && planet.radiusKm > 0);
      assert.ok(planet.orbit.semiMajorAxisAu > 0 && Number.isFinite(planet.temperatureC));
      assert.ok(planet.bondAlbedo > 0 && planet.bondAlbedo < 1);
      assert.ok(planet.atmosphere.pressureBar > 0);
      assert.ok(Math.abs(planet.atmosphere.composition.reduce((s, c) => s + c.percent, 0) - 100) < 1e-8);
      assert.ok(planet.atmosphere.composition.every(c => Number.isFinite(c.percent) && c.percent > 0));
      const optics = planetAppearance(planet).atmosphere;
      assert.ok(Number.isFinite(optics.height) && optics.height > 0);
      assert.ok(Number.isFinite(optics.molecules.opticalDepth550));
      labels.add(planet.type); masses.add(planet.massEarth);
      if (planet.appearance.terrain === 'gas') gas++; else solid++;
    }
  }
  assert.ok(gas > 0 && solid > 0 && labels.size > 5 && masses.size > 100);
});

test('physical surface texture and cache respond to material changes', () => {
  const bulk = { ...samplePlanetBulk(seededRandom(19), 1, 1), envelopeFraction: 0 };
  const appearance = derivePlanetEnvironment(bulk, 1, 1, 19, 24).appearance;
  const altered = { ...appearance, physical: { ...appearance.physical, ironFraction: .9, oxidation: .98 } };
  assert.notEqual(terrainCacheKey(appearance, 64), terrainCacheKey(altered, 64));
  assert.notDeepEqual(createTexture(appearance, 32, 16), createTexture(altered, 32, 16));
  assert.ok(validTerrain(createGlobeTexture(appearance, 64), appearance, 64));
});
