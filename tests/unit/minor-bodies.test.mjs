import assert from 'node:assert/strict';
import { test } from 'node:test';
import { systems, orionSystem } from '../../src/galaxy.ts';
import { minorScene, minorSystem } from '../../src/minor-bodies.ts';
import { exclusionZone } from '../../src/orbital-stability.ts';
import { binaryStabilityLimits } from '../../src/binary-stability.ts';
import { orbitalPeriodHours, auInSceneUnits } from '../../src/stellar-system.ts';
import { readRoute, systemHref } from '../../src/navigation.ts';

test('catalog candidates respect host-specific exclusions and keep legacy target identifiers', () => {
  for (const system of systems) {
    const model = minorSystem(system);
    if (system.blackHole) { assert.equal(model, undefined); continue; }
    assert.deepEqual(minorSystem({ ...system }), model);
    assert.equal(model.bodies.filter(b => b.kind === 'asteroid').length, model.belts.length ? 2 : 0);
    assert.ok(model.bodies.filter(b => b.kind === 'comet').length <= 1);
    assert.ok(model.hosts.length <= 2);
    for (const belt of model.belts) {
      const host = model.hosts.find(h => h.id === belt.host);
      const inner = belt.axis - belt.width, outer = belt.axis + belt.width;
      assert.ok(belt.width > 0 && inner > 0 && inner >= host.inner && outer <= host.outer);
      for (const planet of system.planets.filter(p => (p.orbitCenter === 'primary') === (belt.host === 'primary'))) {
        const zone = exclusionZone(planet, host.mass);
        assert.ok(outer < zone.inner || inner > zone.outer, system.code);
      }
      if (system.binary) {
        const limits = binaryStabilityLimits(system.binary.orbit, system.star.massSolar, system.binary.companion.massSolar);
        assert.ok(belt.host === 'primary' ? outer < .8 * limits.primaryOuterAu : inner > 1.25 * limits.circumbinaryInnerAu);
      }
    }
    for (const body of model.bodies) {
      assert.ok(!system.planets.some(p => p.id === body.id));
      const { eccentricity: e, semiMajorAxisAu: a } = body.orbit;
      assert.ok(e >= 0 && e < 1 && a > 0);
      if (body.kind === 'asteroid') assert.ok(model.belts.some(b =>
        b.host === body.host && a*(1-e) > b.axis-b.width && a*(1+e) < b.axis+b.width));
    }
  }
  assert.deepEqual(minorSystem(orionSystem).bodies.map(b => b.id), ['asteroid-1','asteroid-2','comet-1']);
});

test('host-local samples are deterministic, lazy and translate on their own trajectory', () => {
  const origin = h => [h, 2, -3];
  for (const s of systems.filter(s => s.star)) {
    const scene = minorScene(s, origin);
    const model = minorSystem(s);
    assert.ok(scene.groups.length <= 2);
    assert.equal(scene.groups.reduce((n,g) => n+g.annuli.length,0),model.belts.length);
    for (const group of scene.groups) {
      assert.deepEqual(group.centerAt(12), group.host === 'primary' ? origin(12) : [0,0,0]);
      if (group.comet) assert.equal(group.comet.host, group.host);
      for (const annulus of group.annuli) {
        assert.ok(annulus.profile.population > 0 && annulus.profile.massEarth > 0);
        assert.deepEqual(annulus.sampleAt(5),annulus.sampleAt(5));
        for (let i=0;i<64;i++) {
        const { basis: [a,b], period, eccentricity, phase } = annulus.sampleAt(i);
        assert.ok(period > 0 && eccentricity >= 0 && eccentricity <= .04);
        assert.ok(phase >= 0 && phase < 2*Math.PI);
        const radius = Math.hypot(...a);
        assert.ok(model.belts.some(belt => belt.host === group.host &&
          radius*(1-eccentricity) >= (belt.axis-belt.width)*auInSceneUnits-1e-8 &&
          radius*(1+eccentricity) <= (belt.axis+belt.width)*auInSceneUnits+1e-8));
        assert.ok(Math.abs(radius * Math.sqrt(1-eccentricity**2)-Math.hypot(...b)) < 1e-7);
        }
      }
    }
    for (const target of scene.targets) {
      const host = model.hosts.find(h => h.id === target.host);
      const period = orbitalPeriodHours(target.orbit, host.mass);
      const relative = h => target.positionAt(h).map((x,i) => x-target.centerAt(h)[i]);
      const start = relative(-5);
      relative(period-5).forEach((x,i) => assert.ok(Math.abs(x-start[i]) < 1e-7));
      assert.notDeepEqual(relative(period/2-5),start);
    }
  }
});

test('synthetic mixed binary retains both primary and circumbinary belts', () => {
  const template = systems.find(s => s.binary);
  const planet = (a, primary, i) => ({ ...orionSystem.planets[0], id: 'fixture-'+i,
    massEarth: .1, orbitCenter: primary ? 'primary' : undefined,
    orbit: { ...orionSystem.planets[0].orbit, semiMajorAxisAu:a, eccentricity:0 } });
  const system = { ...template, binary: { ...template.binary, orbit: {
    ...template.binary.orbit, semiMajorAxisAu:10, eccentricity:0 } },
    planets:[planet(.3,true,1),planet(1,true,2),planet(32,false,3),planet(50,false,4)] };
  const model = minorSystem(system);
  assert.deepEqual(new Set(model.belts.map(b=>b.host)),new Set(['primary','barycenter']));
  const scene = minorScene(system, h=>[h,0,0]);
  assert.equal(scene.groups.length,2);
  assert.deepEqual(new Set(scene.targets.filter(b=>b.kind==='asteroid').map(b=>b.host)),new Set(['primary','barycenter']));
  assert.equal(scene.groups.reduce((n,g)=>n+g.annuli.length,0),model.belts.length);
});

test('minor observation links resolve only valid local objects', () => {
  const previous = globalThis.window;
  try {
    for (const system of [orionSystem, systems[2]]) {
      for (const body of minorSystem(system).bodies) {
        globalThis.window = { location: { hash: systemHref(system, 'minor/' + body.id) } };
        assert.deepEqual(readRoute(), { page: 'observe', system, planet: body });
      }
      globalThis.window.location.hash = systemHref(system, 'minor/missing');
      assert.equal(readRoute().page, 'catalog');
    }
  } finally {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  }
});
