import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IcosahedronGeometry, Vector3 } from 'three';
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
  const shadow = createMinorShadow(geometry);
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
  shadow.dispose();
  assert.equal(disposed, 2);
  assert.equal(shadow.map.value, null);
  geometry.dispose();
});
