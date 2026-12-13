import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vector3 } from 'three';
import { createCameraTransfer, framingFromCamera, orbitUp } from '../../src/camera-flight.ts';
import { sampleScaleFlight } from '../../src/scale-flight.ts';
import { minorScene } from '../../src/minor-bodies.ts';
import { initialOrbitMapView, orbitMapDirection } from '../../src/orbit-map-camera.ts';
import { systems } from '../../src/galaxy.ts';
import { createSystemSimulation } from '../../src/system-simulation.ts';
import { createStellarLight, earthRadiusKm } from '../../src/stellar-system.ts';
import { createBlackHoleScene } from '../../src/black-hole.ts';

const zero = [0, 0, 0];
const vector = point => new Vector3(...point);
const pose = (position, target = zero, up = [0, 1, 0]) => ({ position, target, up, near: .01, far: 1e8 });
const direction = view => vector(view.target).sub(vector(view.position)).normalize();
function frame(start, target, distance) {
  const { longitude, latitude, roll } = framingFromCamera(start, target);
  const position = vector(start.position).sub(vector(target)).setLength(distance).add(vector(target));
  return pose(position.toArray(), target, orbitUp(longitude, latitude, roll));
}

test('open transfers take a straight line and one continuous turn including reversals and poles', () => {
  const start = pose([0, 0, 4]);
  for (const x of [-100, 0, 100]) for (const y of [-100, 0, 100]) for (const z of [-100, 4, 100]) {
    if (x === 0 && y === 0 && z === 4) continue;
    const end = frame(start, [x, y, z], 2);
    const { sample } = createCameraTransfer(start, end, zero, []);
    const line = vector(end.position).sub(vector(start.position)).normalize();
    let last = start, swept = 0;
    for (let i = 1; i <= 240; i++) {
      const view = sample(end, i / 240, zero);
      const step = vector(view.position).sub(vector(last.position));
      assert.ok(step.dot(line) >= 0 && step.cross(line).length() < 1e-9);
      assert.ok(Math.abs(direction(view).dot(vector(view.up))) < 1e-9);
      swept += direction(view).angleTo(direction(last));
      last = view;
    }
    assert.ok(Math.abs(swept - direction(start).angleTo(direction(end))) < 1e-5);
    assert.deepEqual(last, end);
    if (x === 0 && y === 0 && z > 4) assert.ok(vector(end.up).dot(vector(start.up)) > .999);
  }
});

test('departures, map returns and intervening bodies maintain clearance without circling', () => {
  const bodies = [{ position: zero, radius: 1 }, { position: [0, 0, -50], radius: 5 }];
  for (const height of [1.01, 1.5, 4, 20]) for (const x of [0, .1, .7, 1.1, 10]) {
    const start = pose([x, 0, height]);
    const end = pose([x, 0, -100]);
    const { sample } = createCameraTransfer(start, end, zero, bodies);
    let previous = start.position[2];
    for (let i = 0; i <= 1000; i++) {
      const { position } = sample(end, i / 1000, zero);
      for (const body of bodies) assert.ok(vector(position).distanceTo(vector(body.position)) >= body.radius);
      assert.ok(position[2] <= previous && Math.abs(position[0] - x) <= 5.81);
      previous = position[2];
    }
  }
});

test('redirect inherits linear and angular velocity, then settles on a moving target', () => {
  const start = pose([0, 0, 5]);
  const end = frame(start, [0, 1000, 5], 2);
  const history = { pose: pose([-.016, 0, 5], [-.096, 0, 0]), delta: 16 };
  const { duration, sample } = createCameraTransfer(start, end, zero, [], history);
  const first = sample(end, 1 / duration, zero);
  assert.ok(Math.abs(first.position[0] - .001) < .00002);
  assert.ok(Math.abs(direction(first).x - .001) < .00002);
  const moved = pose([1, 998, 5], [1, 1000, 5], end.up);
  assert.ok(vector(sample(moved, .999999, zero).position).distanceTo(vector(moved.position)) < 1e-7);
  assert.deepEqual(sample(moved, 1, zero), moved);
});

test('galaxy flight preserves the horizon across opposite views and moves the marker smoothly', () => {
  const start = { width: 800, height: 600, verticalFov: 48, position: [1, 0, 10], forward: [0, 0, -1], up: [0, 1, 0] };
  const end = { ...pose([0, 0, -100]), projection: 'perspective', verticalFov: 48 };
  let last = -Infinity;
  for (let i = 0; i < 300; i++) {
    const { view, marker } = sampleScaleFlight(start, zero, end, i / 300);
    assert.ok(view.up[1] > .99999);
    assert.ok(marker.x >= last - 1e-6 && marker.x <= 400.00001);
    last = marker.x;
  }
});

test('orbit map opens at the original low viewing angle', () => {
  for (const system of systems) {
    const { longitude, latitude } = initialOrbitMapView(system, zero);
    const { forward } = orbitMapDirection(longitude, latitude);
    assert.ok(Math.abs(forward[1] + Math.sin(.18)) < 1e-12);
  }
});

test('all catalog body pairs and map returns at the reference epoch', t => {
  let routes = 0;
  for (const system of systems) {
    const state = createSystemSimulation(system).stateAt(0);
    const bodies = system.planets.map(p => ({ position: state.get(p.id).position, radius: p.radiusKm / earthRadiusKm }));
    if (system.blackHole) {
      const hole = createBlackHoleScene(system.blackHole);
      bodies.push({ position: hole.position, radius: hole.horizonRadius * hole.diskOuterRadius });
    } else {
      const minors = minorScene(system, () => state.get(system.star.id).position);
      for (const body of minors.targets) {
        bodies.push({ position: body.positionAt(0), radius: body.radiusKm / earthRadiusKm });
      }
      for (const star of [system.star, system.binary?.companion].filter(Boolean)) {
        bodies.push({ position: state.get(star.id).position, radius: createStellarLight(star).radius });
      }
    }
    const extent = Math.max(...bodies.map(body => vector(body.position).length() + body.radius));
    const map = pose([0, extent * 2, extent * 3]);
    for (const from of [...bodies, null]) for (const to of [...bodies, null]) {
      if (from === to) continue;
      const start = from ? pose(vector(from.position).add(new Vector3(0, 0, from.radius * 2)).toArray(), from.position) : map;
      const end = to ? frame(start, to.position, to.radius * 3) : map;
      const { sample } = createCameraTransfer(start, end, from?.position, bodies);
      let last = start;
      for (let i = 1; i <= 64; i++) {
        const view = sample(end, i / 64, zero);
        assert.ok(direction(last).angleTo(direction(view)) < .2, system.id);
        for (const body of bodies) {
          assert.ok(vector(view.position).distanceTo(vector(body.position)) >= body.radius, system.id);
        }
        last = view;
      }
      routes++;
    }
  }
  t.diagnostic(routes + ' directed routes in ' + systems.length + ' systems');
});
