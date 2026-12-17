// Local Vite integration check. Exercise the real scheduler, including idle
// frames, without depending on the catalog UI for exact occultation geometry.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { launchBrowser } from './cdp.mjs';

const out = process.env.SURV_TEST_RESULTS ?? 'test-results/frame';
await mkdir(out, { recursive: true });
const browser = await launchBrowser({ chrome: process.env.CHROME_BIN, log: out + '/chromium.log' });
const { call, evaluate } = browser;
try {
  const url = new URL('/manifest.webmanifest', process.env.SURV_TEST_URL ?? 'http://127.0.0.1:5173/');
  await call('Page.navigate', { url: url.href });
  await new Promise(resolve => setTimeout(resolve, 500));
  await evaluate(`(${setup})()`, 180000);
  const idle = await evaluate('sample().frameTime');
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal(await evaluate('sample().frameTime'), idle, 'idle renderer kept drawing');
  for (const [name, x] of [['visible', 2], ['occulted', 0], ['outside', 10]]) {
    const peak = await evaluate(`observe(${x})`);
    console.log(name, peak);
    const { data } = await call('Page.captureScreenshot', { format: 'png' });
    await writeFile(out + '/' + name + '.png', Buffer.from(data, 'base64'));
    if (name === 'visible') assert.ok(peak > 180);
    else assert.ok(peak < 100);
  }
  const cached = await evaluate('toggleBloom()');
  assert.equal(cached.reusedCapture, true);
  assert.equal(cached.sceneDrawCalls, 0);
  assert.equal(cached.bloomTargetBytes, 0);
  await call('Emulation.setTouchEmulationEnabled', { enabled: true });
  await call('Emulation.setDeviceMetricsOverride', { width: 360, height: 640, deviceScaleFactor: 2, mobile: true });
  const resized = await evaluate('waitForFrame(s => s?.pixelRatio === 1.5)');
  assert.deepEqual([resized.width, resized.height], [480, 270]);
  assert.equal(resized.reusedCapture, false);
  const recovered = await evaluate('restoreScene()', 180000);
  assert.equal(recovered.reusedCapture, false);
  assert.equal(recovered.width, 480);
  assert.ok(recovered.sceneDrawCalls > 0);
  await evaluate('disposeScene()');
  console.log('Frame contract passed');
} finally {
  await browser.close();
}

async function setup() {
  const { createSpaceRenderer } = await import('/src/space-renderer.ts');
  const { orionSystem } = await import('/src/galaxy.ts');
  const { companionsOf } = await import('/src/system-simulation.ts');
  const moonSurfaces = orionSystem.planets.flatMap(parent =>
    companionsOf(orionSystem, parent).moons.map(moon => moon.appearance));
  const { graphicsPresets } = await import('/src/graphics-settings.ts');
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'width:320px;height:180px';
  document.body.replaceChildren(canvas);
  const ready = Promise.withResolvers();
  const recovered = Promise.withResolvers();
  let restoring = false;
  const noop = () => {};
  const renderer = createSpaceRenderer(canvas, {
    onFrame() {
      if (restoring) recovered.resolve(renderer.getPerformanceSnapshot());
      else ready.resolve();
    },
    onError(error) {
      if (restoring) recovered.reject(error);
      else ready.reject(error);
    },
    onStartup: noop, onFlight: noop, onGalaxyFlight: noop,
    onContextLost: ready.reject, onContextRestored: noop,
  });
  // Physical gains keep the diffuse Milky Way below the dark-pixel threshold.
  const settings = { quality: graphicsPresets.medium, exposureMode: 'manual', exposureEV: 0, performanceOverlay: true };
  renderer.setGraphicsSettings(settings);
  renderer.setSystem(orionSystem, {
    planets: [{ id: 'disk', position: [2,0,0], radius: 1, appearance: moonSurfaces[0] }],
    lights: [{ position: [0,0,-5], radius: .6, color: [1,1,1], irradiance: 100000 }],
  });
  renderer.setDestination(orionSystem);
  function pose(x) {
    renderer.setCamera({ projection: 'perspective', position: [x,0,5], target: [x,0,0],
      near: .1, far: 100, verticalFov: 48 }, 0);
  }
  renderer.requestSystemUpdate(() => pose(0));
  await ready.promise;
  window.sample = renderer.getPerformanceSnapshot;
  window.waitForFrame = async test => {
    for (let i = 0; i < 300; i++) {
      await new Promise(requestAnimationFrame);
      const current = window.sample();
      if (test(current)) return current;
    }
    throw Error('Frame was not submitted ' + JSON.stringify({ dpr: devicePixelRatio, frame: window.sample() }));
  };
  // Texture refinement now includes small visible bodies. Wait until the
  // worker has settled before asserting that an idle frame stays idle.
  await window.waitForFrame(s => s && (() => {
    const d=renderer.getTextureLodDiagnostics();
    return !d.pending && (d.unavailable || d.bodies.every(b => b.target === undefined || b.width >= b.target));
  })());
  const beforeReuse = window.sample().frameTime;
  renderer.requestSystemUpdate(() => pose(0));
  await window.waitForFrame(s => s?.reusedCapture && s.frameTime !== beforeReuse);
  window.observe = async x => {
    const last = window.sample().frameTime;
    renderer.requestSystemUpdate(() => {
      renderer.setPlanetPosition('disk', [x === 10 ? 0 : x,0,0]);
      pose(x === 10 ? x : 0);
    });
    await window.waitForFrame(s => s.frameTime !== last);
    const gl = canvas.getContext('webgl2');
    const pixel = new Uint8Array(4);
    gl.readPixels(canvas.width >> 1, canvas.height >> 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    return Math.max(pixel[0], pixel[1], pixel[2]);
  };
  window.toggleBloom = () => {
    renderer.setGraphicsSettings({ ...settings, quality: { ...settings.quality, bloom: false } });
    return window.waitForFrame(Boolean);
  };
  window.restoreScene = async () => {
    const loss = canvas.getContext('webgl2').getExtension('WEBGL_lose_context');
    if (!loss) throw Error('Context loss test unavailable');
    restoring = true;
    await new Promise(resolve => {
      canvas.addEventListener('webglcontextlost', resolve, { once: true });
      loss.loseContext();
    });
    await new Promise(requestAnimationFrame);
    if (window.sample()) throw Error('Stale frame after context loss');
    loss.restoreContext();
    return recovered.promise;
  };
  window.disposeScene = renderer.dispose;
}
