import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldRegisterServiceWorker, desktopWindow, fullscreenController } from '../../src/platform.ts';

test('only production web builds register a service worker', () => {
  assert.equal(shouldRegisterServiceWorker(true, 'production', true), true);
  assert.equal(shouldRegisterServiceWorker(true, 'desktop', true), false);
  assert.equal(shouldRegisterServiceWorker(false, 'development', true), false);
  assert.equal(shouldRegisterServiceWorker(true, 'production', false), false);
});

test('native fullscreen is used only for desktop builds', async () => {
  let active = false;
  const native = { isFullscreen: async () => active, setFullscreen: async value => { active = value; } };
  const host = Object.assign(new EventTarget(), { __TAURI__: { window: { getCurrentWindow: () => native } } });
  assert.equal(desktopWindow(host, 'production'), undefined);
  assert.equal(desktopWindow(host, 'desktop'), native);
  assert.equal(desktopWindow({}, 'desktop'), undefined);
  const doc = Object.assign(new EventTarget(), { fullscreenEnabled: false });
  const controller = fullscreenController(doc, host, native);
  assert.equal(controller.supported, true);
  await controller.toggle();
  assert.equal(await controller.isActive(), true);
  await controller.toggle();
  assert.equal(await controller.isActive(), false);
  let updates = 0;
  const stop = controller.subscribe(() => updates++);
  host.dispatchEvent(new Event('resize'));
  stop();
  host.dispatchEvent(new Event('resize'));
  assert.equal(updates, 1);
});

test('browser fullscreen remains available without a native window', async () => {
  const doc = Object.assign(new EventTarget(), { fullscreenEnabled: true, fullscreenElement: null });
  doc.documentElement = { requestFullscreen: async () => { doc.fullscreenElement = doc.documentElement; } };
  doc.exitFullscreen = async () => { doc.fullscreenElement = null; };
  const controller = fullscreenController(doc, new EventTarget());
  assert.equal(controller.supported, true);
  await controller.toggle();
  assert.equal(controller.isActive(), true);
  await controller.toggle();
  assert.equal(controller.isActive(), false);
});
