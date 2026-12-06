import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {launchBrowser} from './cdp.mjs';
import {compareCounters,imageBudget,imagePass} from './regression-budgets.mjs';
import {compareBuilds} from './build-size.mjs';

const [baseDir,headDir,output]=process.argv.slice(2);
if(!baseDir||!headDir||!output||!process.env.CHROME_BIN)throw Error('Usage: CHROME_BIN=... node tests/browser/compare-runs.mjs BASE HEAD OUTPUT');
await mkdir(output,{recursive:true});
const json=async(dir,name)=>JSON.parse(await readFile(join(dir,name),'utf8'));
const [base,head,baseSize,headSize]=await Promise.all([
  json(baseDir,'report.json'),json(headDir,'report.json'),json(baseDir,'build-size.json'),json(headDir,'build-size.json')
]);
if(base.failure||head.failure||base.mode!=='gpu'||head.mode!=='gpu'||JSON.stringify(base.settings)!==JSON.stringify(head.settings))throw Error('Incompatible or failed E2E reports');
const result={imageBudget,build:compareBuilds(baseSize,headSize),startupMs:{base:base.startupMs,head:head.startupMs},scenes:[],warnings:[],unmatched:[]};
const browser=await launchBrowser({chrome:process.env.CHROME_BIN,log:join(output,'compare-chromium.log'),gpu:false});
try{
  const original=new Map(base.scenes.map(s=>[s.name,s]));
  if(original.size!==base.scenes.length||new Set(head.scenes.map(s=>s.name)).size!==head.scenes.length||head.scenes.length===0)throw Error('Invalid scene checkpoint set');
  for(const scene of head.scenes){
    const previous=original.get(scene.name);
    if(!previous){result.unmatched.push({name:scene.name,reason:'candidate-only checkpoint'});continue;}
    original.delete(scene.name);
    if(previous.hash!==scene.hash||JSON.stringify(previous.canvas)!==JSON.stringify(scene.canvas)){result.unmatched.push({name:scene.name,reason:'route or canvas changed'});continue;}
    const a=(await readFile(join(baseDir,scene.name+'.png'))).toString('base64');
    const b=(await readFile(join(headDir,scene.name+'.png'))).toString('base64');
    const {diff,...pixels}=await browser.evaluate(`(async()=>{
      async function decode(data){
        const img=new Image();img.src='data:image/png;base64,'+data;await img.decode();
        const c=document.createElement('canvas');c.width=img.width;c.height=img.height;
        const ctx=c.getContext('2d',{willReadFrequently:true});ctx.drawImage(img,0,0);
        return {c,ctx,p:ctx.getImageData(0,0,c.width,c.height)};
      }
      const a=await decode(${JSON.stringify(a)}),b=await decode(${JSON.stringify(b)});
      if(a.c.width!==b.c.width||a.c.height!==b.c.height)throw Error('Image dimensions differ');
      const count=a.c.width*a.c.height,d=a.ctx.createImageData(a.c.width,a.c.height);
      let total=0,changed=0,peak=0;
      for(let i=0;i<d.data.length;i+=4){
        let max=0;
        for(let k=0;k<3;k++){
          const error=Math.abs(a.p.data[i+k]-b.p.data[i+k]);
          total+=error;max=Math.max(max,error);d.data[i+k]=Math.min(255,error*4);
        }
        peak=Math.max(peak,max);if(max>8)changed++;d.data[i+3]=255;
      }
      a.ctx.putImageData(d,0,0);
      return {width:a.c.width,height:a.c.height,mae:total/(count*3),changedFraction:changed/count,peak,diff:a.c.toDataURL('image/png').split(',')[1]};
    })()`);
    const counters=compareCounters(previous.rows,scene.rows,['galaxy','galaxy-zoom','galaxy-reset'].includes(scene.name));
    const passed=imagePass(pixels);
    await writeFile(join(output,scene.name+'-diff.png'),Buffer.from(diff,'base64'));
    result.scenes.push({name:scene.name,pixels,passed,counters,timing:{
      baseCPU:previous.rows['CPU 장면 / HDR'],headCPU:scene.rows['CPU 장면 / HDR'],
      baseGPU:previous.rows['GPU 장면 / HDR'],headGPU:scene.rows['GPU 장면 / HDR']
    }});
    if(!passed)result.warnings.push(scene.name+': image difference exceeds reporting threshold');
  }
  for(const name of original.keys())result.unmatched.push({name,reason:'base-only checkpoint'});
}finally{
  await browser.close();
  await writeFile(join(output,'comparison.json'),JSON.stringify(result,null,2));
}
const fmt=n=>Number.isFinite(n)?n.toFixed(3):'—';
console.log('### Paired base / candidate regression');
console.log('| Scene | RGB MAE (0–255) | Pixels Δ > 8 | Image | Counter warnings |');
console.log('|---|---:|---:|---|---|');
for(const s of result.scenes)console.log('| '+[s.name,fmt(s.pixels.mae),fmt(100*s.pixels.changedFraction)+'%',s.passed?'Similar':'Changed',s.counters.filter(c=>c.warning).map(c=>c.key).join(', ')||'None'].join(' | ')+' |');
console.log('\n| Build payload (diagnostic) | Base KiB | Candidate KiB | Change KiB |');
console.log('|---|---:|---:|---:|');
for(const s of result.build)console.log('| '+[s.key,fmt(s.base/1024),fmt(s.head/1024),fmt(s.delta/1024)].join(' | ')+' |');
console.log('\nFresh-capture scene counter comparisons: '+result.scenes.filter(s=>s.counters.find(c=>c.key==='sceneDraws').comparable).length+'/'+result.scenes.length+'. Only settled fresh galaxy submissions are directly comparable; all resource counters are diagnostic.');
console.log('Image differences, build size, resource counters, startup and CPU/GPU timings are diagnostic only; gzip totals are per-file estimates, not measured network traffic. No visual similarity threshold blocks CI.');
for(const item of result.unmatched)console.log('Unmatched checkpoint: '+item.name+' — '+item.reason);
for(const warning of result.warnings)console.log('Visual observation: '+warning);
