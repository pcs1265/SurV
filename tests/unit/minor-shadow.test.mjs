import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BufferGeometry, Float32BufferAttribute, IcosahedronGeometry, Matrix3, Vector3 } from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { createOcclusionTree, createShadowTiles, shadowTileSide } from '../../src/minor-occlusion.ts';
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

test('shadow atlas caches body-space lighting, restores HDR state and releases targets', () => {
  const geometry = new IcosahedronGeometry();
  const tree = createOcclusionTree(geometry);
  const shadow = createMinorShadow(geometry, tree);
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
    clearDepth() { assert.notEqual(current, original); },
    render(scene, camera) {
      assert.equal(scene.children[0].geometry, geometry);
      assert.equal(this.autoClear, false);
      assert.ok(current.width <= 2048);
      camera.updateMatrixWorld();
      draws++;
    },
  };
  const axis = new Vector3(0, 1, 0);
  shadow.update(renderer, axis, 0, 800);
  assert.equal(current, original);
  assert.equal(renderer.autoClear, true);
  assert.equal(shadow.count.value, 1);
  shadow.map.value.renderTarget.addEventListener('dispose', () => disposed++);
  shadow.update(renderer, axis, .02, 800);
  assert.equal(disposed, 1);
  assert.equal(shadow.count.value, diskSamples);
  shadow.update(renderer, axis, .02, 800);
  assert.equal(draws, 1 + diskSamples);
  axis.set(0, 0, 1);
  shadow.update(renderer, axis, .02, 800);
  assert.equal(draws, 1 + 2 * diskSamples);
  assert.ok(axis.clone().applyMatrix3(shadow.views[0]).z > .999);
  const fail = { ...renderer, render() { throw Error('interrupted'); } };
  assert.throws(() => shadow.update(fail, axis, .03, 800), /interrupted/);
  assert.equal(current, original);
  assert.equal(fail.autoClear, true);
  assert.equal(shadow.count.value, 0);
  shadow.update(renderer, axis, .02, 800);
  assert.equal(draws, 1 + 3 * diskSamples);
  shadow.map.value.renderTarget.addEventListener('dispose', () => disposed++);
  let released = false;
  shadow.tileMap.value.addEventListener('dispose', () => { released = true; });
  shadow.dispose();
  assert.ok(released);
  tree.dispose();
  assert.equal(disposed, 2);
  assert.equal(shadow.map.value, null);
  geometry.dispose();
});

test('occlusion tree encloses every face and skips whole subtrees in texture order', () => {
  const source = new IcosahedronGeometry(1, 8);
  const indexed = mergeVertices(source);
  for (const geometry of [source, indexed]) {
    const tree = createOcclusionTree(geometry);
    const { data, width } = tree.image;
    const position = geometry.getAttribute('position');
    let vertex = 0;
    function check(node) {
      const start = node * 4;
      const end = data[start + 3];
      const faces = data[start + 7];
      assert.ok(end > node && end * 4 <= data.length);
      let next = node + 2;
      if (!faces) {
        for (let child = 0; child < 2; child++) {
          for (let axis = 0; axis < 3; axis++) {
            assert.ok(data[start + axis] <= data[4 * next + axis]);
            assert.ok(data[start + 4 + axis] >= data[4 * next + 4 + axis]);
          }
          next = check(next);
        }
      } else {
        assert.ok(faces <= 4);
        for (let i = 0; i < faces * 3; i++, vertex++, next++) {
          for (let axis = 0; axis < 3; axis++) {
            const value = data[4 * next + axis];
            assert.equal(value, position.getComponent(geometry.index?.getX(vertex) ?? vertex, axis));
            assert.ok(data[start + axis] <= value && value <= data[start + 4 + axis]);
          }
        }
      }
      assert.equal(next, end);
      return end;
    }
    assert.ok(check(0) > width);
    assert.equal(vertex, geometry.index?.count ?? position.count);
    tree.dispose();
    geometry.dispose();
  }
});

test('occlusion tree rejects empty or incomplete faces', () => {
  const geometry = new BufferGeometry();
  for (const vertices of [0, 2]) {
    geometry.setAttribute('position', new Float32BufferAttribute(new Float32Array(vertices * 3), 3));
    assert.throws(() => createOcclusionTree(geometry), /triangle mesh/);
  }
});

test('a narrow disk shares depth without losing rays or accumulating stale rotation', () => {
  const geometry = new IcosahedronGeometry();
  const tree = createOcclusionTree(geometry);
  const shadow = createMinorShadow(geometry, tree);
  let draws = 0;
  const renderer = {
    capabilities: { maxTextureSize: 4096 },
    getRenderTarget: () => null,
    getActiveCubeFace: () => 0,
    getActiveMipmapLevel: () => 0,
    setRenderTarget() {},
    clearDepth() {},
    render(scene, camera) {
      camera.updateMatrixWorld();
      draws++;
    },
  };
  const axis = new Vector3(0, 0, 1);
  const sine = .002;
  shadow.update(renderer, axis, sine, 800);
  assert.equal(shadow.count.value, diskSamples);
  assert.equal(draws, 1);
  const rays = diskDirections(axis, sine, diskSamples);
  for (const [i, ray] of rays.entries()) {
    assert.ok(ray.clone().applyMatrix3(shadow.views[i]).z > 1 - 1e-12);
  }
  assert.ok(Math.abs(shadow.disk.value.z - rays.reduce((a, r) => a + r.z, 0) / diskSamples) < 1e-12);
  shadow.update(renderer, new Vector3(.00008, 0, 1).normalize(), sine, 800);
  assert.equal(draws, 1);
  shadow.update(renderer, new Vector3(.00016, 0, 1).normalize(), sine, 800);
  assert.equal(draws, 2);
  shadow.update(renderer, axis, .02, 800);
  assert.equal(draws, 2 + diskSamples);
  let released = false;
  shadow.tileMap.value.addEventListener('dispose', () => { released = true; });
  shadow.dispose();
  assert.ok(released);
  tree.dispose();
  geometry.dispose();
});

test('shadow tiles retain possible blockers across the disk and cached rotations', () => {
  const geometry = new IcosahedronGeometry(1, 18);
  const tree = createOcclusionTree(geometry);
  const nodes = tree.image.data;
  const tiles = createShadowTiles(tree);
  const data = tiles.texture.image.data;
  const side = shadowTileSide;
  const view = new Matrix3();
  function check(angle, spread) {
    const c = Math.cos(angle), s = Math.sin(angle);
    view.set(c, 0, s, 0, 1, 0, -s, 0, c);
    tiles.update(view, spread);
    const bin = x => Math.max(0, Math.min(side - 1, Math.floor((1 + x) * side / 2)));
    let checked = 0;
    for (let node = 0; node < nodes[3];) {
      const k = node * 4;
      if (!nodes[k + 7]) {
        node += 2;
        continue;
      }
      for (let i = k + 8; i < nodes[k + 3] * 4; i += 12) {
        if (-s * nodes[i + 3] + c * nodes[i + 11] > spread) continue;
        const mean = j => (nodes[j] + nodes[j + 4] + nodes[j + 8]) / 3;
        const u = c * mean(i) + s * mean(i + 2);
        for (const delta of [-2 * spread, 0, 2 * spread]) {
          const id = bin(mean(i + 1)) * side + bin(u + delta);
          const run = data.subarray(data[id], data[id + 1]);
          assert.ok(run.some(start => start <= node && nodes[start * 4 + 3] > node));
        }
        checked++;
      }
      node = nodes[k + 3];
    }
    assert.ok(checked > 3000);
    return tiles.texture.version;
  }
  const first = check(0, .002);
  assert.ok(data[1] === data[0]); // Empty corner outside the projected sphere.
  assert.equal(check(.0001, .002), first);
  assert.ok(check(.4, .002) > first);
  const broad = check(.4, .04);
  assert.equal(check(.8, .04), broad);
  assert.ok(check(.8, 0) > broad);
  tiles.texture.dispose();
  tree.dispose();
  geometry.dispose();
});
