// Local diagnostic only. Run with CHROME_BIN and a Vite development server.
import { launchBrowser } from '../tests/browser/cdp.mjs';

const repeats = Number(process.env.SURV_REPEATS ?? 1);
if (!Number.isSafeInteger(repeats) || repeats < 1) throw Error('Expected a positive repeat count');
const browser = await launchBrowser({ chrome: process.env.CHROME_BIN, log: process.argv[2] ?? 'frame-chrome.log' });
try {
  await browser.call('Page.navigate', { url: new URL('/manifest.webmanifest', process.env.SURV_TEST_URL ?? 'http://127.0.0.1:5173/').href });
  await new Promise(resolve => setTimeout(resolve, 500));
  const samples = await browser.evaluate(`(${measure})(${repeats})`, 360000);
  console.log(JSON.stringify(samples));
} finally {
  await browser.close();
}

async function measure(repeats) {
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
  const noop = () => {};
  const renderer = createSpaceRenderer(canvas, {
    onFrame: ready.resolve, onError: ready.reject, onStartup: noop, onFlight: noop,
    onGalaxyFlight: noop, onContextLost: ready.reject, onContextRestored: noop,
  });
  renderer.setGraphicsSettings({ quality: graphicsPresets.medium, performanceOverlay: true, exposureMode: 'hdr', exposureEV: 0 });
  const planets = Array.from({ length: 24 }, (_, i) => ({
    id: String(i), radius: 1, position: [100000 + (i % 8 - 3.5) * 3, 3 * (Math.floor(i / 8) - 1), 0],
    appearance: moonSurfaces[i % moonSurfaces.length],
  }));
  renderer.setSystem(orionSystem, { planets, lights: [{ position: [100100, 40, 100], radius: 2, color: [1,1,1], irradiance: 20000 }] });
  renderer.setDestination(orionSystem);
  function move(i) {
    renderer.setCamera({ projection: 'perspective', near: .1, far: 200000, verticalFov: 48,
      target: [100000,0,0], position: [100000 + 12 * Math.sin(i * .08),0,15] }, 0);
  }
  renderer.requestSystemUpdate(() => move(0));
  await ready.promise;
  const frames = [];
  for (let run = 0; run < repeats; run++) {
    for (let i = -12; i <= 80; i++) {
      const last = renderer.getPerformanceSnapshot().frameTime;
      renderer.requestSystemUpdate(() => move(Math.min(i, 64)));
      let snapshot;
      do {
        await new Promise(requestAnimationFrame);
        snapshot = renderer.getPerformanceSnapshot();
      } while (snapshot.frameTime === last);
      if (i > 0) frames.push(snapshot);
    }
  }
  renderer.dispose();
  return frames;
}
