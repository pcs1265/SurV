import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Group } from 'three';
import { createEclipseFrame } from '../../src/eclipse.ts';

function body(x, y, z, radius) {
  const group = new Group();
  group.position.set(x, y, z);
  group.scale.setScalar(radius);
  return { group };
}

const sun = { position: [0, 0, 100], radius: 2 };

test('each star sees only intervening bodies, even when outside the camera', () => {
  const target = body(0, 0, 0, 1);
  const moon = body(0, 0, 5, .2);
  moon.group.visible = false;
  const frame = createEclipseFrame();
  const { eclipseCount, eclipseDisk, eclipseStar } = frame.uniforms;
  frame.update(1, target.group, 1, [sun, { ...sun, position: [100, 0, 0] }],
    [target, moon, body(0, 0, -4, 1), body(0, 0, 105, 1), body(0, 8, 5, 1), body(5, 0, 0, 1)]);
  assert.deepEqual(eclipseCount.value.toArray(), [1, 1]);
  assert.deepEqual(eclipseStar.value[0].toArray(), [.01, .02]);
  assert.equal(eclipseDisk.value[2], 5);
  assert.equal(eclipseDisk.value[eclipseDisk.value.length / 2], 5);
});

test('a lunar eclipse follows receiver rotation, reuses camera-only frames and clears on exit', () => {
  const moon = body(0, 0, 0, .2);
  moon.group.rotation.y = Math.PI / 2;
  const planet = body(0, 0, 5, 1);
  const frame = createEclipseFrame();
  const { eclipseCount, eclipseDisk } = frame.uniforms;
  frame.update(0, moon.group, 1, [sun], [planet, moon]);
  assert.equal(eclipseDisk.value[0], -25);
  assert.equal(eclipseDisk.value[3], 5);
  frame.update(0, moon.group, 1, [sun], { [Symbol.iterator]() { assert.fail(); } });
  planet.group.position.x = 4;
  frame.update(1, moon.group, 1, [sun], [planet, moon]);
  assert.equal(eclipseCount.value.x, 0);
});

test('retain grazing penumbra and ring-only intersections, clear stale light slots', () => {
  const frame = createEclipseFrame();
  const target = body(0, 0, 0, 1);
  const others = [body(1.25, 0, 5, .2), body(2, 0, 5, .2)];
  frame.update(1, target.group, 1, [sun], others);
  assert.equal(frame.uniforms.eclipseCount.value.x, 1);
  frame.update(2, target.group, 2.3, [sun], others);
  assert.equal(frame.uniforms.eclipseCount.value.x, 2);
  frame.update(3, target.group, 1, [], others);
  assert.deepEqual(frame.uniforms.eclipseCount.value.toArray(), [0, 0]);
});
