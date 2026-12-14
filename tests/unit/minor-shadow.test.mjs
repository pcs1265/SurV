import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BufferGeometry, Float32BufferAttribute, IcosahedronGeometry, BoxGeometry, PlaneGeometry, Ray, Triangle, Vector3 } from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { createFootprints, surfaceTable, tableWidth } from '../../src/minor-occlusion.ts';
import { createMinorShadow, diskDirections, diskSamples } from '../../src/minor-shadow.ts';

test('stellar disk rays stay inside the apparent limb and balance about the center', () => {
  for (const axis of [new Vector3(0, 1, 0), new Vector3(3, -2, 1).normalize()]) {
    for (const sine of [0, .012, .3, 1]) {
      const rays = diskDirections(axis, sine, diskSamples);
      assert.deepEqual(rays[0], axis);
      const sum = new Vector3();
      for (const ray of rays) {
        assert.ok(Math.abs(ray.length() - 1) < 1e-12);
        assert.ok(ray.dot(axis) >= Math.sqrt(1 - sine*sine) - 1e-12);
        sum.add(ray);
      }
      assert.ok(sum.normalize().distanceTo(axis) < 1e-12);
    }
  }
});

test('face addresses preserve triangle order, position and orientation with either index layout', () => {
  for (const g of [new IcosahedronGeometry(1, 6), mergeVertices(new IcosahedronGeometry(1, 6))]) {
    const table = surfaceTable(g);
    const vertices = g.getAttribute('position');
    assert.equal(table.count * 3, g.index?.count ?? vertices.count);
    assert.ok(table.count > tableWidth);
    for (let i = 0; i < table.count; i++) {
      const t = new Triangle();
      for (const [v, p] of [t.a, t.b, t.c].entries()) {
        const j = i*3+v;
        p.fromBufferAttribute(vertices, g.index?.getX(j) ?? j);
        assert.deepEqual(new Vector3().fromArray(table.data, j*4), p);
      }
      const n = t.getNormal(new Vector3());
      for (let k = 0; k < 3; k++) assert.ok(Math.abs(n.getComponent(k)-table.data[12*i+4*k+3]) < 1e-6);
    }
  }
  for (const size of [0, 1, 4]) {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(new Float32Array(3*size), 3));
    assert.throws(() => surfaceTable(g), /triangle mesh/);
  }
});

test('every analytic hit survives angular binning, including shared edges and overlapping casters', () => {
  const plane = surfaceTable(new PlaneGeometry(1, 1, 32, 32));
  const box = surfaceTable(new BoxGeometry(.5, .55, .2, 5, 4, 2).translate(0, 0, .45));
  const grid = createFootprints(plane, box);
  const triangles = Array.from({ length: box.count }, (_, i) =>
    new Triangle(...[0, 4, 8].map(k => new Vector3().fromArray(box.data, 12*i+k))));
  const ray = new Ray(), hit = new Vector3();
  let checked = 0;
  for (const axis of [new Vector3(0, 0, 1), new Vector3(.4, .2, 1).normalize()]) {
    const { pairs, ranges } = grid.build(axis, .15);
    for (const d of diskDirections(axis, .14, 9)) {
      ray.direction.copy(d);
      for (let i = 0; i < plane.count; i++) {
        ray.origin.fromArray(plane.data, 12*i).lerp(new Vector3().fromArray(plane.data, 12*i+4), .37);
        const start = ranges[2*i], end = start+ranges[2*i+1];
        for (let j = 0; j < triangles.length; j++) {
          const {a, b, c} = triangles[j];
          if (!ray.intersectTriangle(a, b, c, true, hit)) continue;
          let found = false;
          for (let k = start; k < end; k++) if (pairs[2*k] === i && pairs[2*k+1] === j) found = true;
          assert.ok(found, 'missing projected blocker '+j+' for '+i);
          checked++;
        }
      }
    }
  }
  assert.ok(checked > 3000);
});

test('cone updates preserve HDR state, stagger dirty bands and release both targets after failures', () => {
  const plane = surfaceTable(new PlaneGeometry(1, 1, 32, 32));
  const box = surfaceTable(new BoxGeometry(.4, .4, .1).translate(0, 0, .45));
  const shadow = createMinorShadow(plane, box);
  const original = {};
  let current = original, draws = 0, disposed = 0;
  const renderer = {
    capabilities: { maxTextureSize: 2048 },
    autoClear: true,
    getRenderTarget: () => current,
    getActiveCubeFace: () => 3,
    getActiveMipmapLevel: () => 2,
    setRenderTarget(target, face, level) {
      if (target === original) assert.deepEqual([face, level], [3, 2]);
      current = target;
    },
    render() {
      assert.equal(this.autoClear, false);
      assert.ok(current.width <= 2048);
      draws++;
    },
  };
  const axis = new Vector3(0, 0, 1);
  shadow.update(renderer, axis, .002);
  assert.equal(current, original);
  assert.equal(renderer.autoClear, true);
  assert.equal(shadow.count.value, diskSamples);
  const before = draws;
  const target = shadow.edges.value.renderTarget;
  assert.equal(target.textures.length, 1);
  assert.equal(target.width, tableWidth);
  assert.equal(target.depthBuffer, false);
  shadow.update(renderer, axis, .002);
  shadow.update(renderer, new Vector3(.004, 0, 1).normalize(), .002);
  assert.equal(draws, before);
  const next = new Vector3(.009, 0, 1).normalize();
  shadow.update(renderer, next, .002);
  assert.equal(draws, before+1);
  assert.deepEqual(shadow.rays, diskDirections(next, .002, diskSamples));
  shadow.update(renderer, next, 0);
  assert.equal(shadow.count.value, 1);
  for (const resource of [shadow.ranges.value, shadow.edges.value.renderTarget]) {
    resource.addEventListener('dispose', () => disposed++);
  }
  const fail = { ...renderer, render() { throw Error('interrupted'); } };
  assert.throws(() => shadow.update(fail, axis, .16), /interrupted/);
  assert.equal(current, original);
  assert.equal(fail.autoClear, true);
  assert.equal(shadow.count.value, 0);
  assert.equal(disposed, 2);
  shadow.update(renderer, axis, .002);
  assert.equal(shadow.count.value, 9);
  shadow.dispose();
  assert.equal(shadow.count.value, 0);
  assert.equal(shadow.ranges.value.renderTarget, null);
});

test('a reversed rotation discards predicted records and a worker failure forces synchronous updates', () => {
  const previous = globalThis.Worker;
  const jobs = [];
  let active, stopped = 0;
  globalThis.Worker = class {
    constructor() { active = this; }
    postMessage(job) { if ('band' in job) jobs.push(job); }
    terminate() { stopped++; }
  };
  const table = surfaceTable(new PlaneGeometry(1, 1, 32, 32));
  const shadow = createMinorShadow(table);
  const renderer = {
    capabilities: { maxTextureSize: 2048 },
    autoClear: true,
    getRenderTarget: () => null,
    getActiveCubeFace: () => 0,
    getActiveMipmapLevel: () => 0,
    setRenderTarget() {},
    render() {},
  };
  const move = x => shadow.update(renderer, new Vector3(x, 0, 1).normalize(), .002);
  try {
    move(0);
    move(.002);
    assert.equal(jobs.length, 4);
    const predicted = jobs[0];
    const grid = createFootprints(table, table);
    const records = grid.build(new Vector3(...predicted.axis), predicted.chord, predicted.first, predicted.end);
    active.onmessage({ data: { ...predicted, ...records } });
    move(.007);
    assert.equal(jobs.length, 5);
    // These deliberately unusable records must never be uploaded.
    active.onmessage({ data: { ...jobs[1], count: Infinity } });
    move(-.02);
    assert.equal(shadow.count.value, diskSamples);
    active.onerror();
    assert.equal(stopped, 1);
    move(.03);
    assert.equal(shadow.count.value, diskSamples);
    assert.equal(active.onmessage, null);
  } finally {
    shadow.dispose();
    if (previous === undefined) delete globalThis.Worker;
    else globalThis.Worker = previous;
  }
});

test('wide stellar disks retain every sampled footprint once without filling the gaps between rays', () => {
  const plane = surfaceTable(new PlaneGeometry(1, 1, 16, 16));
  const box = surfaceTable(new BoxGeometry(.55, .5, .12, 12, 12, 3).translate(0, 0, .4));
  const grid = createFootprints(plane, box);
  const axis = new Vector3(0, 0, 1);
  const directions = diskDirections(axis, .53, diskSamples);
  const first = 64, end = 400;
  const expected = Array.from({ length: end - first }, () => new Set());
  for (const ray of directions) {
    const { pairs, count } = grid.build(ray, .02, first, end);
    for (let i = 0; i < count; i++) expected[pairs[2*i] - first].add(pairs[2*i+1]);
  }
  const broad = grid.build(axis, .58, first, end).count;
  const { pairs, ranges, count } = grid.buildSamples(directions, .02, first, end);
  assert.ok(count > 0 && count < broad);
  for (const [i, hits] of expected.entries()) {
    const start = ranges[2*i];
    assert.equal(ranges[2*i+1], hits.size);
    assert.deepEqual(new Set(Array.from({ length: hits.size }, (_, k) => pairs[2*(start+k)+1])), hits);
  }
});
