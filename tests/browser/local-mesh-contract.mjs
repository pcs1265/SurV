import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {launchBrowser} from './cdp.mjs';

const chrome=process.env.CHROME_BIN;
const url=process.env.SURV_MESH_TEST_URL??'http://127.0.0.1:4173/scripts/local-mesh-smoke.html';
const output='test-results';
assert.ok(chrome,'CHROME_BIN is required');
await mkdir(output,{recursive:true});
const browser=await launchBrowser({chrome,log:join(output,'chrome.log')});
let last='',cursor=0;
try{
  await browser.call('Page.navigate',{url},20000);
  const deadline=performance.now()+180000;
  while(performance.now()<deadline){
    // Real-time DevTools polling rather than a virtual time budget. If the
    // renderer is blocked in compilation, the last console stage survives.
    try{
      const state=await browser.evaluate("document.querySelector('#result')?.textContent??''",5000);
      if(state&&state!==last){last=state;console.log(state);}
      if(last.startsWith('FAIL:'))throw Error(last);
      if(last.startsWith('PASS:'))break;
    }catch(error){
      if(!/Runtime.evaluate timed out|Execution context|Cannot find context|Inspected target navigated/.test(String(error)))throw error;
    }
    for(;cursor<browser.events.length;cursor++){
      const event=browser.events[cursor];
      if(event.method==='Runtime.consoleAPICalled'&&event.params.args?.[0]?.value==='LOCAL_MESH_STAGE')
        console.log('STAGE',event.params.args[1]?.value);
    }
    await sleep(250);
  }
  assert.match(last,/^PASS: 16 shared-depth cases; 8 finite RGB transport cases; 19 terrain page cases; 10 displaced terrain cases; 2 atmosphere atlas cases$/,'last reported state: '+last);
}finally{
  await writeFile(join(output,'local-mesh-status.txt'),last);
  await writeFile(join(output,'local-mesh-events.json'),JSON.stringify(browser.events,null,2));
  await browser.close();
}
