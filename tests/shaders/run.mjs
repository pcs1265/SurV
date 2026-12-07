import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {launchBrowser} from '../browser/cdp.mjs';
const [url,dir]=process.argv.slice(2);
if(!url||!dir||!process.env.CHROME_BIN)throw Error('Usage: CHROME_BIN=... node tests/shaders/run.mjs URL OUTPUT');
await mkdir(dir,{recursive:true});
const browser=await launchBrowser({chrome:process.env.CHROME_BIN,log:join(dir,'chromium.log'),gpu:true});
try{
  await browser.call('Page.navigate',{url});
  const deadline=performance.now()+600000;
  let last=0;
  while(performance.now()<deadline){
    const report=await browser.evaluate('window.benchmarkReport??null');
    if(report){
      for(const item of report.cases.slice(last)){
        console.log(item.name,JSON.stringify(item.samples.map(s=>({wall:s.wallMs,gpu:s.gpuMs,calls:s.calls}))));
      }
      last=report.cases.length;
      if(report.status!=='pending'){
        await writeFile(join(dir,'report.json'),JSON.stringify(report,null,2));
        if(report.status!=='pass')throw Error(report.error??'Benchmark failed');
        break;
      }
    }
    await sleep(500);
  }
  const final=await browser.evaluate('window.benchmarkReport??null');
  if(final?.status!=='pass')throw Error('Benchmark timed out: '+JSON.stringify(final));
}finally{
  await writeFile(join(dir,'browser-events.json'),JSON.stringify(browser.events,null,2));
  await browser.close();
}
