import assert from 'node:assert/strict';
import test from 'node:test';
import { relaxProfile, simulateGeology } from '../../src/geology.ts';
import { createGlobeTexture, createTexture } from '../../src/terrain.ts';
import { validTerrain } from '../../src/terrain-cache.ts';
import { planets } from '../../src/planets.ts';

const body = { radiusKm: 1800, gravity: 1.6, pressureBar: 0, iceFraction: 0, activity: .55, reliefScale: 2 };
const bedrock = (x,y,z) => .2 + .08*x*y + .04*z;
const sphere = Array.from({ length: 3000 }, (_, i) => {
  const y = (i+.5)/1500-1, r = Math.sqrt(1-y*y);
  return [r*Math.cos(i*2.4), y, r*Math.sin(i*2.4)];
});

test('landslides move volume into lows and conserve annular volume', () => {
  const volume = h => h.reduce((sum,v,i) => sum + v*(2*i+1),0);
  const h = Float64Array.of(-5,-5,2,0,0);
  const initial = volume(h);
  relaxProfile(h,1,.25,1);
  assert.ok(h[1] > -5 && h[2] < 2 && h[3] > 0);
  relaxProfile(h,1,.25,79);
  assert.ok(h.every((v,i) => !i || Math.abs(v-h[i-1])<.26));
  assert.ok(Math.abs(volume(h)-initial)<1e-10);
  assert.throws(() => relaxProfile(h,0,1,1), RangeError);
  assert.throws(() => simulateGeology(1,{...body,gravity:0},bedrock), RangeError);
});

test('the same spherical history is independent of sampling order and face', () => {
  const model = simulateGeology(27,body,bedrock);
  const results = sphere.map(p => model.sample(...p));
  const replay = simulateGeology(27,body,bedrock);
  for (let i=sphere.length-1; i>=0; i--) assert.deepEqual(replay.sample(...sphere[i]),results[i]);
  assert.ok(results.some(v => v.ejecta>0));
  assert.ok(results.some(v => v.basalt>0));
  assert.ok(results.some((v,i) => v.heightKm < model.scaleKm*bedrock(...sphere[i])));
  for (const z of [-1,0,1]) {
    const s = 1/Math.hypot(1,1,z);
    const a = model.sample(s,s,z*s), b = model.sample(s+1e-10,s-1e-10,z*s);
    assert.ok(Math.abs(a.heightKm-b.heightKm)<1e-6);
  }
});

test('activity, impact filtering, composition and gravity affect the shared model', () => {
  const sample = changes => {
    const m = simulateGeology(81,{...body,activity:0,...changes},bedrock);
    return sphere.map(p => m.sample(...p));
  };
  const dry = sample({});
  assert.ok(dry.every(v => v.basalt===0));
  assert.notDeepEqual(dry,sample({gravity:9.81}));
  assert.notDeepEqual(dry,sample({iceFraction:.8}));
  assert.deepEqual(sample({exposure:0}), sample({pressureBar:1e6}));
  assert.ok(dry.some(v => v.ejecta>0));
  assert.ok(simulateGeology(1,{...body,radiusKm:50},bedrock).scaleKm<=1.6);
});

test('solid texture precision survives cache validation and preview generation', () => {
  const a = planets[0].appearance;
  const cube = createGlobeTexture(a,64);
  assert.ok(validTerrain(cube,a,64));
  assert.ok(cube.faces.every(f => f instanceof Uint16Array));
  assert.equal(validTerrain({...cube,faces:cube.faces.map(f => new Uint8Array(f.length))},a,64),false);
  const heights = new Float32Array(64*32);
  createTexture(a,64,32,undefined,heights);
  assert.ok(heights.every(v => v>=0 && v<=1));
  assert.ok(new Set(heights).size > 256);
});
