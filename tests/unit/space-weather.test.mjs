import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addWind, auroralOptics, auroralState, magneticAxis, magnetosphere, stellarWind } from '../../src/space-weather.ts';
import { planetAppearance, planets } from '../../src/planets.ts';
import { star, auInSceneUnits } from '../../src/stellar-system.ts';
import { systems } from '../../src/galaxy.ts';
import { createSystemSimulation } from '../../src/system-simulation.ts';
import { initialAuroraState, auroraWidth } from '../../src/aurora-field.ts';
import { createAtmosphereTexture } from '../../src/atmosphere-layers.ts';
import { createAtmosphereSimulation } from '../../src/atmosphere-simulation.ts';

const wind = stellarWind(star);
function sample(distance, time) {
  const flux = { pressure: 0, coupled: 0, transient: 0 };
  addWind(flux, wind, distance, time);
  return flux;
}

test('wind dilutes at equal launch time, superposes and is stable across seeks', () => {
  for (const distance of [0, -1, NaN, Infinity]) assert.equal(sample(distance, 0).pressure, 0);
  for (const time of [-500, 0, 91, 1e6]) {
    const near = sample(1, time);
    const far = sample(2, time + 104);
    for (const key of Object.keys(near)) assert.equal(near[key], 4 * far[key]);
    assert.deepEqual(sample(1, time), near);
    addWind(far, wind, 1, time);
    assert.equal(far.pressure, near.pressure * 1.25);
  }
  assert.ok(stellarWind({ ...star, ageGyr: 1 }).activity > wind.activity);
});

test('stronger wind moves the oval equatorward, weak fields require transient precipitation', () => {
  const dipole = magnetosphere(planets[0]);
  const weak = magnetosphere(planets[1]);
  const quiet = { pressure: 1, coupled: 0, transient: 0 };
  const storm = { pressure: 25, coupled: 20, transient: 24 };
  const calm = auroralState(dipole, quiet);
  const active = auroralState(dipole, storm);
  assert.ok(calm.strength > 0 && calm.strength < active.strength / 100);
  assert.equal(calm.quietFraction, 1);
  assert.ok(active.quietFraction > 0 && active.quietFraction < 1);
  assert.equal(auroralState(dipole, sample(0, 0)).strength, 0);
  assert.ok(auroralState(dipole, storm).latitude < auroralState(dipole, quiet).latitude);
  assert.equal(auroralState(weak, storm).strength, 0);
  assert.ok(auroralState(weak, storm).diffuse > 0);
  assert.equal(auroralState(weak, { ...storm, transient: 0 }).diffuse, 0);
  assert.ok(auroralState(magnetosphere(planets[2]), quiet).strength > 0);
  const sequence = Array.from({ length: 720 }, (_, hour) => auroralState(dipole, sample(.74, hour)).strength);
  assert.ok(Math.min(...sequence) > 0 && Math.min(...sequence) < .005 && Math.max(...sequence) > 1);
  assert.notDeepEqual(magneticAxis(18), magneticAxis(77));
});

test('background varies continuously through the curtain threshold and fades with the wind', () => {
  const dipole = magnetosphere(planets[0]);
  const response = coupled => auroralState(dipole, { pressure: 2, coupled, transient: 0 });
  const threshold = .92 ** 2;
  const below = response(threshold - 1e-9);
  const above = response(threshold + 1e-9);
  assert.equal(below.quietFraction, 1);
  assert.ok(above.quietFraction < 1);
  assert.ok(Math.abs(below.strength - above.strength) < 1e-9);
  assert.ok(Math.abs(above.strength * above.quietFraction - below.strength) < 1e-12);
  const distant = { pressure: 1e-6, coupled: 0, transient: 0 };
  const dim = auroralOptics(planets[0], distant, 1e-5);
  assert.ok(dim.layer.intensity > 0 && dim.layer.intensity < below.strength * 1e-9);
  assert.equal(auroralOptics(planets[0], sample(0, 0), 0), undefined);
  assert.equal(auroralState(dipole, { ...distant, pressure: 1e9 }).strength, 0);
});

test('quiet precipitation uses the evolving curtain field in both hemispheres', () => {
  const appearance = planetAppearance(planets[0]);
  const layer = appearance.atmosphere.layers.find(layer => layer.kind === 'aurora');
  assert.ok(layer.intensity < .005 * layer.peakIntensity);
  assert.ok(layer.intensity > 0);
  const mask = createAtmosphereTexture([layer], appearance, 256, 128);
  const row = 256 * 3;
  assert.ok(mask.subarray(0, row * 40).some(Boolean));
  assert.ok(!mask.subarray(row * 48, row * 80).some(Boolean));
  assert.ok(mask.subarray(row * 88).some(Boolean));
  assert.ok(!createAtmosphereTexture([{ ...layer, intensity: 0 }], appearance, 64, 32).some(Boolean));
  const simulation = createAtmosphereSimulation([layer], appearance);
  // A uniform ring would have nearly constant peak brightness around the pole.
  for (const start of [0, 88]) {
    const peaks = Array.from({ length: 256 }, (_, x) => {
      let peak = 0;
      for (let y = start; y < start + 40; y++) peak = Math.max(peak, mask[y * row + x * 3]);
      return peak;
    });
    assert.ok(Math.max(...peaks) > 4 * Math.min(...peaks));
  }
  assert.ok(simulation.advance(0));
  const initial = initialAuroraState(appearance.seed + 31337, false);
  assert.deepEqual(simulation.data, initial);
  assert.equal(simulation.advance(0), false);
  assert.ok(simulation.advance(19));
  assert.notDeepEqual(simulation.data, initial);
  assert.ok(simulation.advance(0));
  assert.deepEqual(simulation.data, initial);
  for (const pole of [0, 1]) {
    const centers = Array.from({ length: auroraWidth }, (_, x) => initial[(pole * auroraWidth + x) * 4]);
    assert.ok(Math.max(...centers) - Math.min(...centers) > 20);
  }
});

test('composition selects emitting bands and an absent atmosphere emits nothing', () => {
  const planet = planets[0];
  const flux = sample(1, 0);
  const withGas = (gas, pressureBar = 1) => auroralOptics({ ...planet, atmosphere: {
    ...planet.atmosphere, pressureBar, composition: [{ gas, percent: 100 }],
  } }, flux);
  assert.equal(withGas('nitrogen', 0), undefined);
  assert.equal(withGas('argon'), undefined);
  assert.deepEqual(withGas('nitrogen').layer.color, [0, 0, 0]);
  assert.equal(withGas('nitrogen').layer.nitrogen, 1);
  assert.equal(withGas('oxygen').layer.nitrogen, 0);
  assert.equal(withGas('carbonDioxide').layer.color[1] > 0, true);
  assert.equal(withGas('hydrogen').layer.spectrum, 'hydrogen');
  assert.ok(withGas('oxygen', .01).layer.altitudeKm < withGas('oxygen').layer.altitudeKm);
});

test('catalog epochs agree with moving stars including binaries and do not force whole classes on', () => {
  const modes = new Map();
  for (const system of systems) {
    if (!system.star) continue;
    const states = createSystemSimulation(system).stateAt(0);
    for (const planet of system.planets) {
      const flux = sample(0, 0);
      const position = states.get(planet.id).position;
      for (const body of [system.star, system.binary?.companion].filter(Boolean)) {
        const source = states.get(body.id).position;
        addWind(flux, stellarWind(body), Math.hypot(...position.map((x, i) => x - source[i])) / auInSceneUnits, 0);
      }
      const atmosphere = planetAppearance(planet).atmosphere;
      const oval = atmosphere.layers.find(layer => layer.kind === 'aurora');
      if (oval) {
        const state = auroralState(magnetosphere(planet), flux);
        assert.equal(oval.intensity, oval.peakIntensity * state.strength);
        assert.equal(oval.latitude, state.latitude);
        assert.ok(!atmosphere.weather.diffuseEmission);
      }
      // Observational labels must never drive the physical field or emission.
      const relabeled = { ...planet, type: 'arbitrary observation label' };
      assert.deepEqual(magnetosphere(relabeled), magnetosphere(planet));
      assert.deepEqual(planetAppearance(relabeled).atmosphere, atmosphere);
      const topology = planet.appearance.terrain === 'gas' ? 'envelope' : 'solid';
      if (!modes.has(topology)) modes.set(topology, new Set());
      modes.get(topology).add(Boolean(oval?.intensity));
    }
  }
  for (const choices of modes.values()) assert.equal(choices.size, 2);
});

test('a dormant curtain skips atlas updates and resumes at the requested epoch', () => {
  const appearance = planetAppearance(planets[0]);
  const layers = appearance.atmosphere.layers.filter(layer => layer.kind === 'aurora');
  const simulation = createAtmosphereSimulation(layers, appearance);
  assert.equal(simulation.advance(0, false), false);
  assert.ok(simulation.data.every(value => !value));
  assert.equal(simulation.advance(0, true), true);
  assert.equal(simulation.advance(500, false), false);
  assert.equal(simulation.advance(500, true), true);
  const fresh = createAtmosphereSimulation(layers, appearance);
  fresh.advance(500);
  assert.deepEqual(simulation.data, fresh.data);
});
