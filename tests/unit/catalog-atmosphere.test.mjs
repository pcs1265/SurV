import test from 'node:test';
import assert from 'node:assert/strict';
import { orionSystem, systems } from '../../src/galaxy.ts';
import { companionsOf } from '../../src/system-simulation.ts';
import { surfaceGravity } from '../../src/planets.ts';
import { catalogAtmosphere } from '../../src/engine/atmosphere/catalog-atmosphere.ts';
import { createVolumeResidency } from '../../src/engine/atmosphere/volume-residency.ts';

test('ordinary catalog and generated planets and moons carry their own physical inputs', () => {
  for (const system of [orionSystem, systems.find(s => s.id === 's002')]) {
    const moons = system.planets.flatMap(p => companionsOf(system, p).moons);
    assert.ok(moons.some(m => m.atmosphere.pressureBar > 0));
    for (const body of [...system.planets, ...moons]) {
      const { appearance, environment } = catalogAtmosphere(body);
      if (!(body.atmosphere.pressureBar > 0)) {
        assert.equal(environment, undefined);
        continue;
      }
      assert.equal(environment.atmosphere, body.atmosphere);
      assert.equal(environment.radiusKm, body.radiusKm);
      assert.equal(environment.gravity, surfaceGravity(body));
      assert.equal(environment.seed, appearance.seed);
      assert.equal(environment.rotationHours, 'parent' in body ? body.periodHours : body.spin.periodHours);
    }
  }
  const p = orionSystem.planets[0];
  assert.equal(catalogAtmosphere({ ...p, atmosphere: { ...p.atmosphere, pressureBar: 0 } }).environment, undefined);
});

const planets = ['a','b','c','d','e'].map(id => ({
  id, appearance: { seed: id }, environment: { atmosphere: { pressureBar: 1 } },
}));
const tick = () => new Promise(resolve => setImmediate(resolve));
test('one worker serves focus before other visible disks and rechecks demand after motion', async () => {
  const calls = [], applied = [];
  const cache = createVolumeResidency(planets, new AbortController().signal, async input => {
    calls.push(input.appearance.seed);
    return { id: input.appearance.seed };
  });
  const apply = (body, atlas) => applied.push([body.id, atlas?.id]);
  const view = new Map([['a',50],['b',15]]);
  cache.service(view, 'c', apply);
  cache.service(view, 'b', apply);
  assert.deepEqual(calls, ['c']);
  await tick();
  view.delete('a');
  view.set('d',20);
  cache.service(view, undefined, apply);
  await tick();
  cache.service(view, undefined, apply);
  await tick();
  assert.deepEqual(calls, ['c','d','b']);
  assert.deepEqual(applied, [['c','c'],['d','d'],['b','b']]);
  assert.equal(cache.pending('a'), true);
  assert.equal(cache.pending('d'), false);
});

test('initial atmosphere is reused, visible volumes stay pinned, idle volumes can reload', async () => {
  const cache = createVolumeResidency(planets, new AbortController().signal, async () => ({}));
  assert.ok(await cache.load('a'));
  assert.equal(await cache.load('a'), undefined);
  const visible = new Map(planets.map(p => [p.id, 20]));
  const evicted = [];
  const apply = (p, atlas) => { if (!atlas) evicted.push(p.id); };
  for (let i=0; i<5; i++) { cache.service(visible, undefined, apply); await tick(); }
  assert.deepEqual(evicted, []);
  cache.service(new Map([['a', 20]]), 'b', apply);
  assert.deepEqual(evicted, ['c','d']);
  assert.ok(await cache.load('c'));
});

test('late worker completion cannot modify a replacement system with matching body IDs', async () => {
  const controller = new AbortController();
  const cache = createVolumeResidency(planets, controller.signal, async () => ({}));
  let commits = 0;
  cache.service(new Map(), 'a', () => commits++);
  controller.abort();
  await tick();
  assert.equal(commits, 0);
  assert.equal(await cache.load('b'), undefined);
});
