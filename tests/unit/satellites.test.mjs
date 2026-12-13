import assert from 'node:assert/strict';
import { test } from 'node:test';
import { orionSystem, systems } from '../../src/galaxy.ts';
import { companionsOf, createSystemSimulation } from '../../src/system-simulation.ts';
import { earthRadiusKm } from '../../src/stellar-system.ts';
import { moonBasis, satellites } from '../../src/satellites.ts';
import { readRoute } from '../../src/navigation.ts';

test('satellites clear their parent, rings and neighbouring orbits throughout the catalogue', () => {
  for (const system of systems) {
    const ids = new Set(system.planets.map(body => body.id));
    for (const planet of system.planets) {
      const { moons, ring } = companionsOf(system, planet);
      if (ring) assert.ok(ring.outer > ring.inner && ring.inner > 1 && ring.opticalDepth > 0);
      let edge = planet.radiusKm * (ring?.outer ?? 1);
      for (const moon of moons) {
        assert.ok(!ids.has(moon.id));
        ids.add(moon.id);
        assert.ok(moon.distanceKm - moon.radiusKm > edge);
        assert.ok(Number.isFinite(moon.periodHours) && moon.periodHours > 0);
        edge = moon.distanceKm + moon.radiusKm;
      }
    }
  }
});

test('equatorial orbit follows the moving parent and returns after one period', () => {
  const parent = orionSystem.planets.find(body => body.id === 'nereid');
  const { moons, ring } = companionsOf(orionSystem, parent);
  assert.ok(ring);
  assert.equal(moons.length, 3);
  const simulation = createSystemSimulation(orionSystem);
  for (const moon of moons) {
    const [offset, tangent] = moonBasis(moon, 0);
    for (const [fraction, expected] of [[0, offset], [.25, tangent], [1, offset]]) {
      const states = simulation.stateAt(fraction * moon.periodHours);
      const center = states.get(parent.id);
      const state = states.get(moon.id);
      const delta = state.position.map((x, i) => x - center.position[i]);
      assert.ok(Math.abs(Math.hypot(...delta) * earthRadiusKm - moon.distanceKm) < 1e-6);
      assert.ok(delta.every((x, i) => Math.abs(x - expected[i]) < 1e-9));
      assert.ok(Math.abs(delta.reduce((sum, x, i) => sum + x * (state.velocity[i] - center.velocity[i]), 0)) < 1e-8);
    }
  }
  const close = { ...parent, orbit: { ...parent.orbit, semiMajorAxisAu: .001 } };
  assert.deepEqual(satellites(close, 1), { moons: [], ring: undefined });
});

test('moon deep links resolve within the system and reject unknown moons', t => {
  const location = { hash: '#system/orion/moon/nereid-moon-1' };
  globalThis.window = { location };
  t.after(() => { delete globalThis.window; });
  const route = readRoute();
  assert.equal(route.page, 'observe');
  assert.equal(route.planet.parent.id, 'nereid');
  location.hash += '0';
  assert.equal(readRoute().page, 'catalog');
});

test('ring disposal detaches the mesh and releases both GPU resources', async () => {
  const { Group } = await import('three');
  const { createPlanetRing } = await import('../../src/planet-ring.ts');
  const group = new Group();
  const ring = createPlanetRing({ inner: 1.3, outer: 2, opticalDepth: .4 }, {});
  group.add(ring.mesh);
  let releases = 0;
  for (const resource of [ring.mesh.geometry, ring.mesh.material]) {
    resource.addEventListener('dispose', () => releases++);
  }
  ring.dispose();
  assert.equal(releases, 2);
  assert.equal(group.children.length, 0);
});
