import test from 'node:test';
import assert from 'node:assert/strict';
import { partitionAtmosphere } from '../../src/volatile-cycle.ts';
import { gases } from '../../src/atmosphere.ts';
import { derivePlanetEnvironment, samplePlanetBulk, saturationBar, volatileSpecies } from '../../src/planet-formation.ts';
import { seededRandom, systems } from '../../src/galaxy.ts';
import { surveyPhysicalSurface } from '../../src/physical-terrain.ts';

test('mixed gas mass, partial pressures and saturation are mutually consistent', () => {
  const available = { nitrogen: 10000, hydrogen: 100, water: 80000, carbonDioxide: 1200 };
  const cap = { water: .025, carbonDioxide: .01 };
  const gravity = 9.81;
  const result = partitionAtmosphere(available, cap, gravity);
  const vapor = Object.values(result.vapor).reduce((a,b) => a+b,0);
  assert.ok(Math.abs(result.pressureBar - vapor * gravity / 1e5) < 1e-12);
  assert.ok(Math.abs(result.composition.reduce((a,b) => a+b.percent,0) - 100) < 1e-10);
  for (const [gas, total] of Object.entries(available)) {
    assert.ok(Math.abs(result.vapor[gas] + result.condensed[gas] - total) < 1e-9);
    const expected = gravity * result.vapor[gas] / 1e5 * result.meanMolarMass / gases[gas].molarMass;
    assert.ok(Math.abs(result.partialBar[gas] - expected) < 1e-10);
    assert.ok(result.partialBar[gas] <= (cap[gas] ?? Infinity) + 1e-10);
    if (result.condensed[gas] > 1e-8) assert.ok(Math.abs(result.partialBar[gas] - cap[gas]) < 1e-10);
  }
});
test('empty, fully condensed, pure and unsaturated columns are well-defined', () => {
  assert.equal(partitionAtmosphere({}, {}, 10).pressureBar, 0);
  assert.equal(partitionAtmosphere({ water: 1 }, { water: 0 }, 10).pressureBar, 0);
  assert.equal(partitionAtmosphere({ nitrogen: 10000 }, {}, 10).pressureBar, 1);
  assert.equal(partitionAtmosphere({ water: 1 }, { water: 10 }, 10).condensed.water, 0);
  assert.throws(() => partitionAtmosphere({ water: -1 }, {}, 10), RangeError);
  assert.throws(() => partitionAtmosphere({}, {}, 0), RangeError);
});
test('colder surface partitions more of a finite reservoir into condensate', () => {
  const bulk = { ...samplePlanetBulk(seededRandom(42),1,1), envelopeFraction:0,
    volatileInventory: { water:.5, methane:.2, ammonia:.1, carbonDioxide:.2 } };
  const hot = derivePlanetEnvironment(bulk,1,.2,42,24);
  const cold = derivePlanetEnvironment(bulk,1,15,42,24);
  assert.deepEqual(hot.volatileBudget.total, cold.volatileBudget.total);
  assert.ok(cold.volatileBudget.condensed.water > hot.volatileBudget.condensed.water);
  assert.ok(hot.atmosphere.pressureBar > cold.atmosphere.pressureBar);
});
test('catalog volatile conservation and equal-area surface survey are consistent', () => {
  let budgets = 0;
  for (const system of systems) for (const planet of system.planets) {
    const budget = planet.volatileBudget;
    if (budget) {
      budgets++;
      for (const species of volatileSpecies) {
        assert.ok(Math.abs(budget.total[species] - budget.vapor[species] - budget.condensed[species]) < 1e-7 * Math.max(1,budget.total[species]));
        const partial = planet.atmosphere.pressureBar * (planet.atmosphere.composition.find(g => g.gas === species)?.percent ?? 0) / 100;
        assert.ok(partial <= saturationBar(species,budget.coldTrapK) * (1+1e-9) + 1e-10);
      }
    }
    const survey = planet.surfaceSurvey;
    if (!survey) continue;
    assert.ok(Math.abs(survey.liquidFraction + survey.frostFraction + survey.bareFraction - 1) < 1e-10);
    assert.ok(Math.abs(Object.values(survey.liquids).reduce((a,b)=>a+b,0) - survey.liquidFraction) < 1e-10);
    assert.ok(Math.abs(Object.values(survey.frost).reduce((a,b)=>a+b,0) - survey.frostFraction) < 1e-10);
    assert.deepEqual(survey, surveyPhysicalSurface(planet.appearance.physical, planet.appearance.seed));
  }
  assert.ok(budgets > 100);
});
