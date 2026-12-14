import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OrthographicCamera, PerspectiveCamera, Sphere, Vector3 } from 'three';
import { canUsePlanetProxy, captureChange, FrameProjection, RenderFrame } from '../../src/render-frame.ts';
import { defaultGraphicsSettings, graphicsPresets } from '../../src/graphics-settings.ts';
import { systemGalaxyFrame } from '../../src/scale-flight.ts';

const galaxy = { position: [0,0,90000], forward: [0,0,-1], up: [0,1,0],
  width: 800, height: 600, verticalFov: 48, center: [.6,.4] };
const camera = { position: [0,0,3], target: [0,0,0], projection: 'perspective',
  verticalFov: 48, center: [.42,.56], near: .1, far: 100000 };

test('scale flight uses one sky and marker pose and never clips foreground on arrival', () => {
  const state = new RenderFrame();
  let crossings = 0, previous = false, foreground = 0;
  for (let i = 0; i <= 1000; i++) {
    const progress = i / 1000;
    state.resolve(i * 16, progress, 800, 600, galaxy, { camera, hours: -12 }, [0,0,0]);
    state.configure(graphicsPresets.high, 9, true);
    assert.equal(state.timeMs, i * 16);
    assert.equal(state.hours, -12);
    assert.equal(state.revision, 9);
    if (previous !== state.drawSystem) crossings++;
    previous = state.drawSystem;
    assert.equal(state.multisample, state.drawSystem);
    if (!i) {
      assert.equal(state.meteringCenter, galaxy.center);
      assert.equal(state.volumeBudget, 1100000);
      continue;
    }
    const view = state.view;
    assert.ok(view.near > 0 && view.far > view.near);
    if (state.flight) {
      assert.equal(state.flight.sky.center, state.meteringCenter);
      assert.ok(Math.abs(state.flight.marker.x - 800 * view.center[0]) < 1e-6);
      assert.ok(Math.abs(state.flight.marker.y - 600 * view.center[1]) < 1e-6);
    }
    if (state.drawSystem && view.position[2] > 1000) {
      assert.ok(view.position[2] - 500 > view.near);
      foreground++;
    }
  }
  assert.ok(foreground > 0);
  assert.equal(crossings, 1);
  assert.equal(state.view, camera);
  assert.equal(state.flight, undefined);
  assert.equal(state.overview, undefined);
  assert.equal(state.meteringCenter, camera.center);
  state.resolve(18000, 0, 400, 300, galaxy);
  assert.equal(state.view, undefined);
  assert.equal(state.drawSystem, false);
  assert.equal(state.overview.width, 400);
});

test('quality, display clock and physical seeks are independent', () => {
  const frame = new RenderFrame();
  for (const [ms, hours] of [[1,0],[17,0],[33,168],[49,-12]]) {
    frame.resolve(ms, 1, 640, 480, undefined, { camera, hours });
    frame.configure(graphicsPresets.high, 2, false);
    assert.equal(frame.multisample, false);
    assert.equal(frame.hours, hours);
    assert.equal(frame.timeMs, ms);
    frame.configure(graphicsPresets.low, 3, true);
    assert.equal(frame.volumeBudget, 110000);
    assert.equal(frame.atmosphereDetail, .55);
    assert.equal(frame.cloudDetail, false);
    assert.equal(frame.view, camera);
  }
});

test('off-axis overlapping spheres use the same view, frustum and physical pixel grid', () => {
  const frame = new FrameProjection();
  const ortho = new OrthographicCamera(-2,6,3,-1,.01,100);
  const perspective = new PerspectiveCamera(48, 2, .01, 100);
  perspective.setViewOffset(800, 400, 100, -40, 800, 400);
  for (const lens of [ortho, perspective]) {
    lens.position.set(1e9, 2e9, 3e9);
    lens.lookAt(1e9-3, 2e9, 3e9-4);
    lens.updateMatrixWorld();
    frame.prepare(lens);
    frame.resize(lens, 800, 400);
    const radii = [];
    for (const depth of [5,10]) {
      const point = lens.position.clone().add(new Vector3(-.6,0,-.8).multiplyScalar(depth));
      assert.ok(frame.frustum.intersectsSphere(new Sphere(point, .1)));
      const relative = frame.toView(lens, point, new Vector3());
      assert.ok(Math.abs(relative.z + depth) < 1e-10);
      assert.ok(Math.abs(relative.x) < 1e-10);
      radii.push(frame.radiusPixels(.1, -relative.z));
    }
    assert.equal(radii[0] / radii[1], lens === ortho ? 1 : 2);
    frame.resize(lens, 1600, 800);
    assert.ok(Math.abs(frame.radiusPixels(.1, 5) - radii[0] * 2) < 1e-8);
  }
  const sky = systemGalaxyFrame({ ...camera, projection:'orthographic', bounds:ortho }, [0,0,0], 800, 400);
  assert.deepEqual(sky.center, [.25,.75]);
});

test('analytic depth requires a representable gap to both clip planes', () => {
  assert.equal(canUsePlanetProxy(23,1,5,.1,10), true);
  assert.equal(canUsePlanetProxy(24,1,5,.1,10), false);
  assert.equal(canUsePlanetProxy(1,1,1.1,.1,10), false);
  assert.equal(canUsePlanetProxy(1,1,9,.1,10), false);
  assert.equal(canUsePlanetProxy(1,1,1e9,1e9-2,2e9), false);
});

test('post changes preserve captures, media and radiance changes invalidate their domains', () => {
  const settings = defaultGraphicsSettings;
  const change = quality => captureChange(settings, { ...settings, quality: { ...settings.quality, ...quality } });
  assert.equal(change({ bloom:false }), 'none');
  assert.equal(captureChange(settings, { ...settings, performanceOverlay:true }), 'none');
  assert.equal(change({ atmosphere:'high' }), 'local');
  assert.equal(change({ multisample:true }), 'local');
  assert.equal(change({ cloudDetail:true }), 'local');
  assert.equal(change({ galaxyVolume:'high' }), 'both');
  assert.equal(captureChange(settings, { ...settings, exposureMode:'hdr' }), 'both');
});
