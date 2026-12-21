import test from 'node:test';
import assert from 'node:assert/strict';
import { measureMarker } from '../../src/marker-layout.ts';

test('intrinsic marker dimensions are reused and invalidated by text, class and viewport', () => {
  let reads = 0;
  const marker = { textContent: 'Orion', className: 'marker-callout',
    get offsetWidth() { reads++; return 80; },
    get offsetHeight() { reads++; return 24; } };
  assert.equal(measureMarker(marker, 800, 600).width, 80);
  assert.equal(measureMarker(marker, 800, 600).height, 24);
  assert.equal(reads, 2);
  marker.textContent = 'Selene';
  measureMarker(marker, 800, 600);
  assert.equal(reads, 4);
  marker.className = 'marker-callout marker-star';
  measureMarker(marker, 800, 600);
  assert.equal(reads, 6);
  measureMarker(marker, 900, 600);
  assert.equal(reads, 8);
});

test('a hidden zero-sized marker is measured again when it appears', () => {
  let visible = false;
  const marker = { textContent: 'Orion', className: 'marker-callout',
    get offsetWidth() { return visible ? 80 : 0; },
    get offsetHeight() { return visible ? 24 : 0; } };
  assert.equal(measureMarker(marker, 800, 600).width, 0);
  visible = true;
  assert.equal(measureMarker(marker, 800, 600).width, 80);
});
