import assert from 'node:assert/strict';
import test from 'node:test';
import { systems } from '../../src/galaxy.ts';
import { planetAppearance, planets } from '../../src/planets.ts';
import { createCloudColumn } from '../../src/cloud-field.ts';
import { createCloudTimeline } from '../../src/cloud-timeline.ts';
import { createAtmosphereSimulation } from '../../src/atmosphere-simulation.ts';
import { hasDeepAtmosphere } from '../../src/air-column.ts';
import { latentHeatJkg } from '../../src/cloud-physics.ts';

const cloudsOf = a => a.atmosphere.layers.filter(l => l.kind === 'cloud');
const catalog = systems.flatMap(s => s.planets).map(planetAppearance);
const multi = catalog.find(a => hasDeepAtmosphere(a) && cloudsOf(a).length >= 3);
const dry = catalog.find(a => hasDeepAtmosphere(a) && !cloudsOf(a).length);

test('catalog atmospheres transport only available species and conserve their individual budgets', () => {
  const species = new Set();
  for (const appearance of catalog) {
    const clouds = cloudsOf(appearance);
    if (!clouds.length && !hasDeepAtmosphere(appearance)) {
      const empty = createAtmosphereSimulation([],appearance);
      assert.equal(empty.advance(0),false);
      assert.equal(empty.data.length,0);
      continue;
    }
    for (const layer of clouds) {
      const p = layer.physics;
      assert.equal(p.species,layer.condensate);
      assert.ok(p.vaporMassFraction > 0);
      assert.equal(p.latentHeat,latentHeatJkg(p.species,p.temperatureK));
      species.add(p.species);
    }
    const column = createCloudColumn(clouds,appearance.seed,appearance,12,7);
    for (let tick=0;tick<9;tick++) column.step(tick);
    const data = new Uint8Array(12*7*4*Math.max(1,clouds.length));
    const sums = column.write(data,0,.5);
    for (const {before,after} of sums)
      assert.ok(Math.abs(before-after)<1e-9*Math.max(1,before));
    for (const b of column.budgets())
      assert.ok(Math.abs(b.residual)<1e-9*Math.max(1,b.initialMass,Math.abs(b.suppliedMass)));
  }
  assert.deepEqual(species,new Set(['water','ammonia','methane','carbonDioxide']));
});

test('Nereid condenses ammonia ice and keeps the same weather when auroras are inserted', () => {
  const a = planetAppearance(planets.find(p => p.id === 'nereid'));
  const clouds = cloudsOf(a);
  assert.deepEqual(clouds.map(l => [l.physics.species,l.phase]),[['ammonia','ice']]);
  const plain = createAtmosphereSimulation(clouds,a);
  const mixed = createAtmosphereSimulation([a.atmosphere.layers.find(l=>l.kind==='aurora'),...clouds],a);
  plain.advance(0);
  mixed.advance(0,false);
  assert.deepEqual(plain.data,mixed.data.subarray(mixed.deckRow*mixed.width*4));
  assert.ok(plain.data.some((v,i)=>i%4===3 && v!==128));
  assert.equal(mixed.advance(0,false),false);
});

test('a dry envelope transports deep particles with no spurious cloud opacity', () => {
  const model = createAtmosphereSimulation([],dry);
  model.advance(0);
  const first = model.data.slice();
  assert.equal(model.deckRow,0);
  assert.ok(first.every((v,i)=>i%4===3 || v===0));
  model.advance(4);
  assert.notDeepEqual(model.data,first);
  model.advance(0);
  assert.deepEqual(model.data,first);
});

test('shared wind is independent of species order across replay windows', () => {
  const layers = cloudsOf(multi);
  const w=32,h=17,stride=w*h*4;
  const forward=createCloudTimeline(layers,12,multi,w,h);
  const reverse=createCloudTimeline([...layers].reverse(),12,multi,w,h);
  const a=new Uint8Array(stride*layers.length),b=a.slice();
  for (const time of [0,62.25,64,-3.5]) {
    forward.write(a,0,time);
    reverse.write(b,0,time);
    for (let i=0;i<stride;i+=4) {
      for (let j=0;j<layers.length;j++) for (let k=0;k<4;k++)
        assert.equal(a[stride*j+i+k],b[stride*(layers.length-1-j)+i+k]);
    }
  }
  assert.throws(()=>createCloudColumn(layers,1,multi,0,h),RangeError);
  assert.throws(()=>createCloudColumn([{physics:{pressureBar:NaN}}],1,multi,w,h),RangeError);
});
