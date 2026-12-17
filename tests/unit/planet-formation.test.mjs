import test from 'node:test';
import assert from 'node:assert/strict';
import { samplePlanetBulk, derivePlanetEnvironment, surfacePhase, saturationBar } from '../../src/planet-formation.ts';
import { seededRandom, systems } from '../../src/galaxy.ts';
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

test('local phase and dielectric data permit different liquids on one world', async () => {
  const { physicalSurfacePoint, surfaceLiquidLimits } = await import('../../src/physical-terrain.ts');
  const { encodeLiquidMaterial, decodeLiquidF0, liquidF0, liquidMaterialChannels } = await import('../../src/liquid-reflection.ts');
  const bulk = { ...samplePlanetBulk(seededRandom(12), 1, 1), envelopeFraction: 0,
    volatileInventory: { water: .5, methane: .45, ammonia: 0, carbonDioxide: 0 } };
  const { physicalSurfaceModel } = await import('../../src/planet-formation.ts');
  const model = physicalSurfaceModel(bulk, 250, 4, 24);
  model.temperatureContrast = 225;
  model.latitudeInsolation = undefined; // Isolate the synthetic phase-boundary fixture.
  model.liquids = ['water','methane'];
  const limits = surfaceLiquidLimits(model);
  assert.equal(physicalSurfacePoint(model, 8, 1, 0, 0, -.2, limits).species, 'water');
  assert.equal(physicalSurfacePoint(model, 8, 0, 1, 0, -.2, limits).species, 'methane');
  const data = new Uint8Array(liquidMaterialChannels * 2);
  encodeLiquidMaterial(data, 0, .6, 1, liquidF0(1.333));
  encodeLiquidMaterial(data, 1, .6, 1, liquidF0(1.29));
  for (let i = 0; i < 2; i++) {
    const index = i * liquidMaterialChannels;
    const actual = decodeLiquidF0(data[index] / 255, data[index+2] / 255, data[index+3] / 255, .04);
    assert.ok(Math.abs(actual - liquidF0(i ? 1.29 : 1.333)) < .001);
  }
});

test('annual illumination is area normalized and obliquity can warm the poles', async () => {
  const { annualMeanInsolation, dailyMeanInsolation, meanOrbitalFlux, latitudeInsolation } = await import('../../src/planet-insolation.ts');
  const low = annualMeanInsolation(0), high = annualMeanInsolation(90);
  assert.ok(low[0] > low.at(-1));
  assert.ok(high[0] < high.at(-1));
  assert.equal(dailyMeanInsolation(1, -.5), 0);
  assert.equal(dailyMeanInsolation(1, .5), .5);
  assert.equal(latitudeInsolation(high, -.5), latitudeInsolation(high, .5));
  for (const values of [low, high, annualMeanInsolation(23.4)]) {
    const mean = values.reduce((sum, v, i) => sum + v * (i === 0 || i === values.length - 1 ? .5 : 1), 0) / (values.length - 1);
    assert.ok(Math.abs(mean - 1) < 1e-12);
    assert.ok(values.every(v => Number.isFinite(v) && v >= 0));
  }
  assert.equal(meanOrbitalFlux(1, 2), .25);
  assert.ok(meanOrbitalFlux(1, 2, .5) > .25);
  assert.throws(() => meanOrbitalFlux(1, 0), RangeError);
});


test('regional cryosphere varies at the same latitude and conserves exposed material area',async()=>{
  const {planets}=await import('../../src/planets.ts');
  const {physicalSurfacePoint,physicalElevation,surfaceIceCoverage,coldSeasonFraction,regionalSurfaceClimate}=await import('../../src/physical-terrain.ts');
  const p=planets[0],m=p.appearance.physical,seed=p.appearance.seed;
  const y=.83,r=Math.sqrt(1-y*y),temperatures=[],ice=[];
  for(let i=0;i<96;i++){
    const angle=2*Math.PI*i/96,x=r*Math.cos(angle),z=r*Math.sin(angle);
    const point=physicalSurfacePoint(m,seed,x,y,z);
    const weights=surfaceIceCoverage(m,point,.55);
    const frozen=Object.values(weights).reduce((a,b)=>a+b,0);
    assert.ok(frozen>=0&&frozen+point.liquid<=1+1e-12);
    temperatures.push(point.temperature);ice.push(frozen);
  }
  assert.ok(Math.max(...temperatures)-Math.min(...temperatures)>3);
  assert.ok(Math.max(...ice)-Math.min(...ice)>.1);
  assert.equal(coldSeasonFraction(273,10,273),.5);
  assert.equal(coldSeasonFraction(300,10,273),0);
  assert.equal(coldSeasonFraction(240,10,273),1);
  // Seasonal basin ice is a condensed reservoir, even when no vapor is
  // available to deposit fresh frost.
  const cold={...m,meanTemperatureK:235,vaporPartialBar:{water:0,methane:0,ammonia:0,carbonDioxide:0}};
  const point=physicalSurfacePoint(cold,seed,1,0,0,-.3);
  assert.ok(point.frozenLiquid>0);
  assert.ok(surfaceIceCoverage(cold,point,.5).water>0);
});
