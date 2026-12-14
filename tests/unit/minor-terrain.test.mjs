import { FrameProjection } from '../../src/render-frame.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PerspectiveCamera, Scene } from 'three';
import { minorTerrain } from '../../src/minor-terrain.ts';
import { createMinorLayer } from '../../src/minor-layer.ts';
import { minorScene } from '../../src/minor-bodies.ts';
import { orionSystem } from '../../src/galaxy.ts';

test('asteroid relief is repeatable and varies in shape across seeds and sizes', () => {
  const sample = (seed, size) => {
    const terrain = minorTerrain({ seed, radiusKm: size, kind: 'asteroid' });
    return Array.from({ length: 512 }, (_, i) => {
      const y = i / 255.5 - 1, r = Math.sqrt(1 - y * y);
      const p = terrain(r * Math.cos(i * 2.4), y, r * Math.sin(i * 2.4));
      assert.ok(Math.hypot(p.x, p.y, p.z) > .15 && p.shade > 0);
      return p;
    });
  };
  const small = sample(0, 50);
  assert.deepEqual(small, sample(0, 50));
  assert.notDeepEqual(small, sample(1, 50));
  assert.notDeepEqual(small, sample(0, 220));
});

test('resolved asteroids share normals across faces, fit the camera radius and release on exit', () => {
  const scene = new Scene();
  const layer = createMinorLayer(scene, { value: 1 }, { value: 1 });
  const model = minorScene(orionSystem, () => [0, 0, 0]);
  const camera = new PerspectiveCamera();
  const projection = new FrameProjection();
  function update() {
    projection.prepare(camera);
    projection.resize(camera, 800, 800);
    layer.update(camera, 0, [], projection);
  }
  layer.set(model);
  update();
  assert.equal(scene.children.length, 0);
  camera.position.set(...model.targets[0].positionAt(0));
  camera.position.z += .1;
  camera.updateMatrixWorld();
  update();
  const [mesh] = scene.children;
  const { position, normal } = mesh.geometry.attributes;
  assert.equal(mesh.receivers.count, 81920);
  assert.equal(position.count, 3 * mesh.receivers.count);
  const shared = new Map();
  for (let i = 0; i < position.count; i++) {
    const key = [position.getX(i), position.getY(i), position.getZ(i)].join(',');
    const n = [normal.getX(i), normal.getY(i), normal.getZ(i)];
    if (shared.has(key)) assert.deepEqual(shared.get(key), n);
    else shared.set(key,n);
  }
  assert.equal(shared.size, 40962);
  let extent = 0;
  for (let i = 0; i < position.count; i++) {
    const length = v => Math.hypot(v.getX(i), v.getY(i), v.getZ(i));
    extent = Math.max(extent, length(position));
    assert.ok(Math.abs(length(normal) - 1) < 1e-6);
  }
  assert.ok(Math.abs(extent - 1) < 1e-6);
  let disposed = 0;
  mesh.geometry.addEventListener('dispose', () => disposed++);
  mesh.material.addEventListener('dispose', () => disposed++);
  mesh.receivers.texture.addEventListener('dispose', () => disposed++);
  update();
  assert.equal(scene.children[0], mesh);
  camera.position.set(0, 0, 0);
  camera.updateMatrixWorld();
  update();
  assert.equal(disposed, 3);
  layer.clear();
  assert.equal(scene.children.length, 0);
  assert.equal(disposed, 3);
});

test('S093-C1 has an irregular solid waist and distinct dust and cliff regions', () => {
  const terrain = minorTerrain({ kind: 'comet', seed: 24032299, radiusKm: 15 });
  const surface = [];
  function section(x) {
    const r = Math.sqrt(1 - x*x);
    let area = 0;
    for (let i = 0; i < 128; i++) {
      const angle = i * Math.PI / 64;
      const p = terrain(x, r * Math.sin(angle), r * Math.cos(angle));
      surface.push(p.texture);
      area += p.y*p.y + p.z*p.z;
    }
    return area;
  }
  const waist = section(-.18);
  assert.ok(waist > .8 * Math.min(section(-.5), section(.3)));
  assert.ok(Math.min(...surface) < .4 && Math.max(...surface) > 1.3);
});

test('rock detail does not produce frequent needle peaks on comet and asteroid profiles', () => {
  for (const [kind, seed, radiusKm] of [
    ['comet', 24032299, 15], ['comet', 33621993, 13],
    ['asteroid', 79640831, 144], ['asteroid', 27790976, 134],
  ]) {
    const terrain = minorTerrain({ kind, seed, radiusKm });
    // Sample about one mesh edge apart. Compare both sides so a broad
    // cliff face alone does not count as a spike.
    const count = 320;
    let peaks = 0;
    for (let i = 0; i < 48; i++) {
      const a = i * Math.PI / 48;
      const profile = Array.from({ length: count }, (_, j) => {
        const b = j * 2 * Math.PI / count;
        const p = terrain(Math.cos(b), Math.sin(b) * Math.cos(a), Math.sin(b) * Math.sin(a));
        return Math.hypot(p.x, p.y, p.z);
      });
      for (let j = 0; j < count; j++) {
        const higher = Math.max(profile[(j + count - 1) % count], profile[(j + 1) % count]);
        const rise = profile[j] - higher;
        assert.ok(rise < .02, `peak height ${rise} for seed ${seed}`);
        if (rise > .01) peaks++;
      }
    }
    assert.ok(peaks < 12, `${peaks} narrow peaks for seed ${seed}`);
  }
});
