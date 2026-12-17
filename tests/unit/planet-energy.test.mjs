import test from 'node:test';
import assert from 'node:assert/strict';
import { radiativeBalance, solveClimate, stefanBoltzmann } from '../../src/planet-energy.ts';
import { systems, seededRandom } from '../../src/galaxy.ts';
import { samplePlanetBulk, derivePlanetEnvironment } from '../../src/planet-formation.ts';

test('gray radiative equilibrium conserves absorbed stellar plus internal flux', () => {
  const baseline = radiativeBalance(280, 1, .3, 25, 0);
  const hot = radiativeBalance(280, 1, .3, 25, 4);
  assert.ok(hot.targetTemperatureK > baseline.targetTemperatureK);
  assert.ok(radiativeBalance(280, 1, .7, 25, 0).targetTemperatureK < baseline.targetTemperatureK);
  const equilibrium = radiativeBalance(hot.targetTemperatureK, 1, .3, 25, 4);
  assert.ok(Math.abs(equilibrium.netWm2) < 1e-10);
  assert.equal(equilibrium.internalWm2, stefanBoltzmann * 25**4);
});
test('joint solver reports actual energy and pressure residuals', () => {
  const result = solveClimate(1, 150, .01, 25, t => ({ pressureBar: t/200, albedo:.3, greenhouse:.7 }));
  assert.ok(result.energy.converged);
  assert.ok(result.energy.relativeResidual <= .0005);
  assert.ok(result.energy.pressureResidual <= .0005);
  const unstable = solveClimate(1,280,1,0, (_t,p) => ({ pressureBar:p < 1 ? 2 : .5, albedo:.3, greenhouse:0 }));
  assert.equal(unstable.energy.converged,false);
  assert.equal(unstable.energy.iterations,80);
});
test('catalog reports bounded and internally consistent climate residuals', () => {
  let count = 0, converged = 0;
  for (const system of systems) for (const planet of system.planets) {
    const energy = planet.climateEnergy;
    if (!energy) continue;
    count++;
    if (energy.converged) converged++;
    assert.ok(Number.isFinite(energy.outgoingWm2) && energy.outgoingWm2 > 0);
    assert.ok(Math.abs(energy.absorbedStellarWm2 + energy.internalWm2 - energy.outgoingWm2 - energy.netWm2) < 1e-8);
    assert.ok(energy.relativeResidual >= 0 && energy.relativeResidual <= 1);
    assert.equal(energy.converged, Math.max(energy.relativeResidual,energy.pressureResidual) <= .0005);
  }
  assert.ok(count > 100);
  assert.ok(converged / count > .9, 'most seeded climates should converge');
});
test('same formation parameters preserve reproducible climate and surface feedback', () => {
  const bulk = { ...samplePlanetBulk(seededRandom(4),1,1), envelopeFraction:0 };
  const a = derivePlanetEnvironment(bulk,1,1,24,25);
  assert.deepEqual(a,derivePlanetEnvironment(bulk,1,1,24,25));
  const b = derivePlanetEnvironment(bulk,1,20,24,25);
  assert.ok(a.temperatureC > b.temperatureC);
  assert.ok(a.surfaceSurvey && b.surfaceSurvey);
});
