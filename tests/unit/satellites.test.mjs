import assert from 'node:assert/strict';
import { test } from 'node:test';
import { orionSystem, systems } from '../../src/galaxy.ts';
import { companionsOf, createSystemSimulation } from '../../src/system-simulation.ts';
import { earthRadiusKm } from '../../src/stellar-system.ts';
import { moonBasis, satellites, shadowFraction } from '../../src/satellites.ts';
import { ringProfile, ringResolution, ringTransmissions, stepsPerOctave, transmissionLayers } from '../../src/ring-profile.ts';
import { readRoute } from '../../src/navigation.ts';

test('satellites clear their parent, rings and neighbouring orbits throughout the catalogue', () => {
  for (const system of systems) {
    const ids = new Set(system.planets.map(body => body.id));
    for (const planet of system.planets) {
      const { moons, ring } = companionsOf(system, planet);
      if (ring) assert.ok(ring.outer > ring.inner && ring.inner > 1 && ring.opticalDepth > 0);
      let edge = planet.radiusKm * (ring?.outer ?? 1);
      for (const moon of moons) {
        assert.ok(moon.climateEnergy.converged, moon.code);
        assert.ok(Number.isFinite(moon.appearance.physical.body.gravity));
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

test('ring disposal detaches the mesh and releases its GPU resources', async () => {
  const { Group } = await import('three');
  const { createPlanetRing } = await import('../../src/planet-ring.ts');
  const group = new Group();
  const ring = createPlanetRing({ inner: 1.3, outer: 2, opticalDepth: .4, seed: 42, thickness: .001 }, {});
  group.add(ring.mesh);
  ring.prepare(.1);
  assert.equal(ring.mesh.visible, false);
  ring.prepare(200);
  assert.equal(ring.mesh.visible, true);
  assert.equal(ring.mesh.material.uniforms.pixelSize.value, .005);
  assert.equal(ring.mesh.material.uniforms.ringProfileMap.value, ring.profile);
  const [farArc] = ring.mesh.children;
  assert.ok(farArc.renderOrder < 0 && ring.mesh.renderOrder > 0);
  assert.equal(farArc.material.uniforms.behind.value, true);
  assert.equal(ring.mesh.material.uniforms.behind.value, false);
  assert.equal(farArc.material.uniforms.pixelSize, ring.mesh.material.uniforms.pixelSize);
  assert.equal(farArc.geometry, ring.mesh.geometry);
  let releases = 0;
  for (const resource of [ring.mesh.geometry, ring.mesh.material, farArc.material, ring.profile, ring.transmission]) {
    resource.addEventListener('dispose', () => releases++);
  }
  ring.dispose();
  assert.equal(releases, 5);
  assert.equal(group.children.length, 0);
});

test('ring profiles have repeatable, distinct bands with open gaps and transparent edges', () => {
  for (const seed of [0, 77, 94, 999999]) {
    const strip = ringProfile(seed, 1.1);
    assert.equal(strip.length, 4 * ringResolution);
    assert.deepEqual(strip, ringProfile(seed, 1.1));
    assert.notDeepEqual(strip, ringProfile(seed + 1, 1.1));
    const depths = strip.filter((_, i) => i % 4 === 0);
    assert.equal(depths[0], 0);
    assert.equal(depths.at(-1), 0);
    assert.ok(Math.max(...depths) > 120);
    const middle = depths.slice(.58 * ringResolution, .83 * ringResolution);
    assert.ok(middle.filter(x => x === 0).length > 60);
    const thin = ringProfile(seed, .3);
    assert.ok(strip.every((value, i) => i % 4 ? thin[i] === value : thin[i] <= value));
  }
  assert.ok(ringProfile(77, 0).every((v, i) => i % 4 || !v));
  assert.throws(() => ringProfile(NaN, 1), RangeError);
  assert.throws(() => ringProfile(77, -1), RangeError);
  assert.throws(() => ringProfile(77, Infinity), RangeError);
});

test('ring shadow filtering preserves transparent gaps and tracks oblique optical paths', () => {
  const strip = ringProfile(77, 1.1);
  const data = ringTransmissions(strip);
  assert.equal(data.length, ringResolution * transmissionLayers);
  for (const mu of [1, .71, .2, .051, .013, .001]) {
    const layer = Math.min(transmissionLayers - 1, -Math.log2(mu) * stepsPerOctave);
    const lo = Math.floor(layer), hi = Math.ceil(layer);
    for (let i = 0; i < ringResolution; i++) {
      const a = data[lo * ringResolution + i], b = data[hi * ringResolution + i];
      const actual = (a + (b - a) * (layer - lo)) / 255;
      const depth = strip[4 * i] * 3 / 255;
      assert.ok(Math.abs(actual - Math.exp(-depth / mu)) < .004);
      if (!depth) assert.equal(actual, 1);
    }
  }
});

test('satellites solve their own material, climate and atmosphere from the parent orbit', () => {
  const parent = orionSystem.planets.find(p => p.id === 'nereid');
  const { moons } = companionsOf(orionSystem, parent);
  const renamed = satellites({ ...parent, id: 'other', name: 'other' }, orionSystem.star.massSolar, orionSystem.luminosity);
  assert.deepEqual(renamed.moons.map(m => m.appearance), moons.map(m => m.appearance));
  assert.equal(new Set(moons.map(m => m.appearance.seed)).size, moons.length);
  const hotter = companionsOf({ ...orionSystem, luminosity: orionSystem.luminosity * 4 }, parent);
  for (const [i, moon] of moons.entries()) {
    assert.ok(moon.massEarth > 0 && moon.massEarth < parent.massEarth);
    assert.equal(moon.appearance.physical.radiusKm, moon.radiusKm);
    assert.equal(moon.appearance.physical.climate.substellar, undefined);
    assert.ok(Math.abs(moon.appearance.physical.climate.omega * moon.periodHours * 3600 - 2*Math.PI) < 1e-12);
    assert.ok(moon.surfaceSurvey.frostFraction > 0);
    assert.ok(hotter.moons[i].temperatureC > moon.temperatureC);
    assert.ok(moon.appearance.atmosphere);
    for (const layer of moon.appearance.atmosphere.layers)
      assert.equal(layer.physics.radiusKm, moon.radiusKm);
  }
});

test('an equatorial moon sees shorter eclipse seasons at high axial tilt', () => {
  assert.ok(Math.abs(shadowFraction(.2, 0) - Math.asin(.2) / Math.PI) < 1e-12);
  assert.ok(shadowFraction(.2, 75) < shadowFraction(.2, 0));
  assert.equal(shadowFraction(0, 0), 0);
});
