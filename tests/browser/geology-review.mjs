import {launchBrowser} from './cdp.mjs';
import {mkdir,writeFile} from 'node:fs/promises';
import {setTimeout as sleep} from 'node:timers/promises';
import assert from 'node:assert/strict';
const out='test-results/geology-1024';
await mkdir(out,{recursive:true});
const browser=await launchBrowser({chrome:process.env.CHROME_BIN,log:out+'/chrome.log'});
try {
  for(const planet of process.argv.length>2 ? process.argv.slice(2) :
    ['selene-moon-1','nereid-moon-1','nereid-moon-2','nereid-moon-3','eira-moon-1','p-1-moon-1','vesper','selene']){
    const system=planet.startsWith('p-')?'카라이나 7':'오리온';
    const query=new URLSearchParams({planet,system,geology:'1',optics:'review'});
    await browser.call('Page.navigate',{url:'http://127.0.0.1:5173/scripts/planet-visual-review.html?'+query});
    const deadline=Date.now()+300000;
    let last;
    while(Date.now()<deadline){
      await sleep(500);
      const result=await browser.evaluate("document.querySelector('#result')?.textContent",120000);
      if(last!==result)console.log(planet,last=result);
      if(result?.startsWith('FAIL:')||result?.startsWith('PASS:'))break;
    }
    assert.equal(last,'PASS: geology');
    const sheet=await browser.evaluate(`(async()=>{
      const canvas=document.createElement('canvas');
      canvas.width=1152;canvas.height=768;
      const ctx=canvas.getContext('2d');
      const images=Object.entries(window.planetVisualCaptures).filter(([k])=>!k.endsWith('-review'));
      if(images.length!==6)throw Error('Missing camera');
      for(const [index,[key,url]] of images.entries()){
        const img=new Image(); img.src=url; await img.decode();
        ctx.drawImage(img,index%3*384,Math.floor(index/3)*384);
      }
      return canvas.toDataURL('image/jpeg',.94);
    })()`,60000);
    await writeFile(out+'/'+planet+'.jpg',Buffer.from(sheet.split(',')[1],'base64'));
  }
}finally{
  await writeFile(out+'/events.json',JSON.stringify(browser.events));
  await browser.close();
}
