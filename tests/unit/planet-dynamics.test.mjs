import test from 'node:test';
import assert from 'node:assert/strict';
import { Vector3 } from 'three';
import { interior, retainedEnvelope, condensedRadiusKm, evolvedSpin, boundaryDynamics } from '../../src/planet-dynamics.ts';
import { physicalSurfaceModel, irradiatedTemperature } from '../../src/planet-formation.ts';
import { physicalSurfacePoint } from '../../src/physical-terrain.ts';
import { thermalField, thermalRadiance } from '../../src/thermal-radiance.ts';
import { deckPoint, zonalFlow } from '../../src/zonal-flow.ts';
import { systems } from '../../src/galaxy.ts';
import { planetPosition } from '../../src/stellar-system.ts';
import { planetHostMass } from '../../src/system-simulation.ts';
import { createSpinTransform } from '../../src/render-rotation.ts';

const bulk = {
  radiusKm: 6371, massEarth: 1, activity: .5, iceFraction: 0, ironFraction: .3,
  oxidation: .3, envelopeFraction: 0,
  volatileInventory: { water: .5, ammonia: 0, methane: 0, carbonDioxide: 0 },
};

test('compressed material volumes, escape and atmospheric visibility respond to physical inputs', () => {
  const rock = condensedRadiusKm(1, 0, 0);
  assert.ok(condensedRadiusKm(1, 1, 0) < rock && rock < condensedRadiusKm(1, 0, 1));
  assert.ok(condensedRadiusKm(8, 0, 0) < 2 * rock);
  assert.equal(retainedEnvelope(1, 6371, .01, 0), .01);
  assert.equal(retainedEnvelope(1, 6371, .01, 1e5), 0);
  const body = interior(bulk);
  assert.ok(Math.abs(body.gravity - 9.82) < .02);
  assert.equal(body.transmission, 1);
  assert.ok(interior({ ...bulk, envelopeFraction: .001 }).buried);
  assert.ok(interior({ ...bulk, activity: .9 }).plateCount > body.plateCount);
  assert.ok(interior({ ...bulk, massEarth: 2 }).reliefScale < body.reliefScale);
  assert.throws(() => condensedRadiusKm(1, .6, .6), RangeError);
  assert.throws(() => retainedEnvelope(1, 0, .1, 1), RangeError);
  assert.throws(() => interior({ ...bulk, massEarth: Infinity }), RangeError);
  assert.throws(() => evolvedSpin(bulk, 0, 1, 10, 0), RangeError);
  assert.throws(() => boundaryDynamics(body, 6371, -1, 300, 12, {}), RangeError);
  assert.throws(() => boundaryDynamics(body, 6371, 1, 300, 12, { substellar: [0,0,0] }), RangeError);
});

test('tidal capture aligns the mean hot spot with the rendered orbit at all longitudes', () => {
  assert.ok(evolvedSpin(bulk, .03, 1, 24, 70).synchronous);
  assert.equal(evolvedSpin(bulk, .03, 1, 24, 70, 0).synchronous, false);
  const rotation = createSpinTransform();
  let locked = 0;
  for (const system of systems) for (const planet of system.planets) {
    if (planet.climateEnergy) assert.ok(planet.climateEnergy.converged, planet.code);
    const sun = planet.appearance.physical.climate.substellar;
    if (!sun) continue;
    locked++;
    const orbit = { ...planet.orbit, eccentricity: 0 };
    for (const fraction of [0, .25, .5, .75]) {
      const hours = planet.spin.periodHours * fraction;
      const direction = new Vector3(...planetPosition(orbit, hours, planetHostMass(system, planet)))
        .normalize().negate().applyQuaternion(rotation({ ...planet.spin, referencePlane: orbit }, hours).invert());
      assert.ok(Math.hypot(direction.z-sun[0], -direction.y-sun[1], direction.x-sun[2]) < 1e-8, planet.code);
    }
  }
  assert.ok(locked > 0);
});

test('synchronous heating conserves mean emitted power and drives visible thermal radiation', () => {
  const model = pressure => physicalSurfaceModel(bulk, 1200, pressure, 24, 0, 0,
    undefined, undefined, undefined, { substellar: [1,0,0] });
  const thin = model(.001);
  assert.ok(thin.climate.directFraction > model(50).climate.directFraction);
  let power = 0;
  for (let i = 0; i < 100; i++) {
    const x = (i + .5) / 50 - 1;
    power += irradiatedTemperature(thin, x, 0, Math.sqrt(1 - x*x)) ** 4 / 100;
  }
  assert.ok(Math.abs(power / 1200**4 - 1) < 1e-12);
  const field = thermalField(thin);
  const [r, g, b] = thermalRadiance(field, [1,0,0]);
  assert.ok(r > g && g > b && r > thermalRadiance(field, [-1,0,0])[0]);
  assert.deepEqual(thermalRadiance(thermalField(), [1,0,0]), [0,0,0]);
});

test('a frozen basin persists across the triple pressure even without a liquid layer', () => {
  for (const pressure of [.001, .007, 1]) {
    const model = physicalSurfaceModel(bulk, 180, pressure, 24, 0, 0);
    const point = physicalSurfacePoint(model, 12, 1, 0, 0, -.1);
    assert.equal(point.liquid, 0);
    assert.equal(point.frozenLiquid, 1);
  }
});

test('deep deck shear increases with rotation and is continuous across the meridian', () => {
  const model = hours => physicalSurfaceModel({ ...bulk, envelopeFraction: .4 }, 130, 1, hours);
  const fast = zonalFlow(model(8));
  assert.ok(fast.waveNumber > zonalFlow(model(120)).waveNumber);
  const point = z => deckPoint(-1, 0, z, 42, fast);
  assert.ok(Math.abs(point(1e-10).shade - point(-1e-10).shade) < 1e-6);
  assert.deepEqual(thermalField(model(8)), [0,0,0,0]);
});
