import assert from 'node:assert/strict';
import { test } from 'node:test';
import { seededRandom } from '../../src/galaxy.ts';
import { planetesimalDisk, beltEccentricityLimit, radialDistribution, sampleAxis, sampleEccentricity,
  writeBeltPosition } from '../../src/asteroid-population.ts';

test('density sampling is deterministic and respects radial excursions', () => {
  const interval = { inner: 1, outer: 2 };
  const giant = { massEarth: 300, orbit: { semiMajorAxisAu: 2.3, eccentricity: .05 } };
  const make = () => {
    const random = seededRandom(123);
    const profile = radialDistribution(interval, [giant], 1, planetesimalDisk(1,1,4,random));
    return Array.from({ length: 1600 }, () => {
      const a = sampleAxis(profile, random);
      const e = sampleEccentricity(a, interval, random);
      assert.ok(a >= interval.inner && a <= interval.outer);
      assert.ok(e >= 0 && e <= beltEccentricityLimit);
      assert.ok(a * (1-e) >= interval.inner && a * (1+e) <= interval.outer);
      return [a,e];
    });
  };
  assert.deepEqual(make(), make());
});

test('giant resonance lowers local radial weight but does not force it to zero', () => {
  const interval = { inner: 1.3, outer: 1.6 };
  const giant = { massEarth: 300, orbit: { semiMajorAxisAu: 2.3, eccentricity: .05 } };
  const disk = planetesimalDisk(1,1,4,seededRandom(44));
  const smooth = radialDistribution(interval, [], 1, disk);
  const depleted = radialDistribution(interval, [giant], 1, disk);
  const index = Math.floor((2.3 / 2 ** (2/3) - interval.inner) / smooth.step);
  const weight = p => p.cdf[index+1] - p.cdf[index];
  assert.ok(weight(depleted) > 0 && weight(depleted) < .65 * weight(smooth));
});

test('map orbit approximation stays within 0.00015 semimajor axes of Kepler solution', () => {
  const result = new Float64Array(3);
  for (const e of [0, .01, .02, .04]) {
    const b = Math.sqrt(1-e*e);
    const particle = { basis: [[1,0,0],[0,b,0]], period: 123.45, eccentricity: e, phase: 1.7 };
    for (const epoch of [-1e10, 0, 1e10]) for (let i=0;i<360;i++) {
      const hours = epoch + particle.period * i / 360;
      const m = 2*Math.PI*(hours % particle.period)/particle.period + particle.phase;
      let E = m;
      for(let k=0;k<8;k++) E -= (E-e*Math.sin(E)-m)/(1-e*Math.cos(E));
      writeBeltPosition(particle,hours,result,0);
      assert.ok(Math.hypot(result[0]-(Math.cos(E)-e), result[1]-b*Math.sin(E)) < .00015);
      assert.ok(result[2] === 0); // signed zero is a valid coordinate
    }
  }
});

test('shared disk integrates number and mass consistently over adjacent annuli', () => {
  const disk = planetesimalDisk(1,1,4,seededRandom(44));
  const whole = radialDistribution({inner:1,outer:2},[],1,disk);
  const left = radialDistribution({inner:1,outer:1.5},[],1,disk);
  const right = radialDistribution({inner:1.5,outer:2},[],1,disk);
  assert.ok(whole.massEarth > 0 && whole.population > 0);
  assert.ok(Math.abs(left.massEarth+right.massEarth-whole.massEarth)/whole.massEarth < 1e-4);
  assert.ok(Math.abs(left.population+right.population-whole.population)/whole.population < 1e-4);
  assert.notEqual(left.population,right.population);
  const old = radialDistribution({inner:1,outer:2},[],1,{...disk,survivalFraction:disk.survivalFraction/2});
  assert.ok(Math.abs(old.population/whole.population-.5)<1e-12);
});
