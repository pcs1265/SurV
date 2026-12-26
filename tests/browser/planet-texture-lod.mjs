// Worker and IndexedDB completion require real time, not Chromium's virtual
// time budget. Reuse the existing CDP harness and preserve CI diagnostics.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { launchBrowser } from './cdp.mjs';

const out = 'test-results';
await mkdir(out, {recursive:true});
const browser = await launchBrowser({chrome:process.env.CHROME_BIN,log:out+'/chrome.log'});
try {
  const url = process.env.SURV_TEST_URL ?? 'http://127.0.0.1:5173/scripts/planet-texture-lod-smoke.html';
  await browser.call('Page.navigate',{url});
  const deadline = Date.now() + 120000;
  let result;
  while (Date.now() < deadline) {
    result = await browser.evaluate("document.getElementById('result')?.textContent");
    if (result?.startsWith('PASS:') || result?.startsWith('FAIL:')) break;
    await sleep(100);
  }
  console.log(result ?? 'Missing result');
  assert.ok(result?.startsWith('PASS:'), result ?? 'Smoke test did not complete');
} finally {
  try {
    // Preserve actual renders even if the visual acceptance gate failed.
    const captures=await browser.evaluate('window.planetVisualCaptures ?? {}');
    for(const [name,url] of Object.entries(captures??{})){
      if(!/^[a-zA-Z0-9_-]+$/.test(name)||typeof url!=='string')continue;
      const match=url.match(/^data:image\/(png|jpeg);base64,(.+)$/);
      if(match)await writeFile(out+'/'+name+'.'+(match[1]==='jpeg'?'jpg':'png'),Buffer.from(match[2],'base64'));
    }
    const metrics=await browser.evaluate('window.planetVisualMetrics ?? null');
    if(metrics)await writeFile(out+'/atmosphere-comparison.json',JSON.stringify(metrics,null,2));
    const dom = await browser.evaluate('document.documentElement.outerHTML');
    await writeFile(out+'/result.html',dom??'');
    await writeFile(out+'/browser-events.json',JSON.stringify(browser.events,null,2));
  } finally { await browser.close(); }
}
