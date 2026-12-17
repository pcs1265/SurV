import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {setTimeout as sleep} from 'node:timers/promises';
import {launchBrowser} from './cdp.mjs';
const out=process.env.SURV_VISUAL_RESULTS??'test-results/planet-visual';
await mkdir(out,{recursive:true});
const browser=await launchBrowser({chrome:process.env.CHROME_BIN,log:out+'/chrome.log'});
try{
  await browser.call('Emulation.setDeviceMetricsOverride',{width:420,height:420,deviceScaleFactor:1,mobile:false});
  await browser.call('Page.navigate',{url:process.env.SURV_TEST_URL??'http://127.0.0.1:4173/scripts/planet-visual-review.html'});
  let result,last;
  const deadline=Date.now()+480000;
  do{
    try{
      result=await browser.evaluate("document.querySelector('#result')?.textContent",120000);
      if(result!==last){console.log('VISUAL_PROGRESS',result);last=result;}
      if(result?.startsWith('PASS:')||result?.startsWith('FAIL:'))break;
    }catch(error){console.log('VISUAL_POLL',String(error));}
    await sleep(500);
  }while(Date.now()<deadline);
  assert.ok(result?.startsWith('PASS:'),result??'GPU capture did not complete');
  const captures=await browser.evaluate('window.planetVisualCaptures');
  for(const [name,url] of Object.entries(captures)){
    const data=url.split(',')[1],review=name.endsWith('-review');
    await writeFile(out+'/'+name+(review?'.jpg':'.png'),Buffer.from(data,'base64'));
    if(review)for(let i=0;i<data.length;i+=4000)console.log('VISUAL_IMAGE '+name+' '+String(i/4000).padStart(3,'0')+' '+data.slice(i,i+4000));
  }
  assert.ok(captures['selene-day']&&captures['selene-default']&&captures['selene-other-hemisphere']);
}finally{
  await writeFile(out+'/events.json',JSON.stringify(browser.events,null,2));
  await browser.close();
}
