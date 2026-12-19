import assert from 'node:assert/strict';
import test from 'node:test';
import { deckReflectance } from '../../src/cloud-climate.ts';
import { planetAppearance, planets } from '../../src/planets.ts';
import { createTexture } from '../../src/terrain.ts';

test('Nereid uses the ammonia spectrum once over a neutral, banded deck', () => {
  const appearance = planetAppearance(planets.find(p => p.id === 'nereid'));
  const { layers, absorption } = appearance.atmosphere;
  const ammonia = layers.find(layer => layer.condensate === 'ammonia');
  assert.ok(absorption.opticalDepth[0] > absorption.opticalDepth[2]);
  const spectrum = deckReflectance(layers);
  ammonia.color.forEach((c, i) => assert.ok(Math.abs(c - spectrum[i]) < 1e-12));
  const texture = createTexture(appearance, 64, 32);
  const values = new Set();
  for (let i = 0; i < texture.length; i += 4) {
    values.add(texture[i]);
    assert.equal(texture[i], texture[i+1]);
    assert.equal(texture[i], texture[i+2]);
  }
  assert.ok(values.size > 10);
});

test('deck material weights condensates by intercepted light and excludes emission', () => {
  const first = { kind: 'cloud', color: [1, .5, .5], coverage: .5, opacity: 1 };
  const second = { kind: 'cloud', color: [.5, .5, 1], coverage: .5, opacity: .5 };
  const glow = { kind: 'aurora', color: [0, 1, 0] };
  assert.deepEqual(deckReflectance([first, glow, second]), [5/6, .5, 2/3]);
  assert.deepEqual(deckReflectance([{ ...first, opacity: 0 }, glow]), [1, 1, 1]);
  assert.deepEqual(deckReflectance([]), [1, 1, 1]);
});
