// Windows-only: enable CDP in the test process, not in the distributed app.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile, open } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

assert.equal(process.platform, 'win32');
assert.ok(process.argv[2], 'Pass the installed or portable SurV executable');
const output = resolve(process.env.SURV_DESKTOP_TEST_RESULTS ?? 'test-results/desktop');
await mkdir(output, {recursive:true});
const profile=await mkdtemp(join(tmpdir(),'surv-webview2-'));
const server=createServer();
await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
const port=server.address().port;
await new Promise(resolve=>server.close(resolve));
const executable=resolve(process.argv[2]);
const processLog=await open(join(output,'process.log'),'w');
const child=spawn(executable,[],{
  cwd:dirname(executable),
  env:{...process.env,WEBVIEW2_USER_DATA_FOLDER:profile,WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-port='+port+' --remote-debugging-address=127.0.0.1 --disable-background-timer-throttling --disable-renderer-backgrounding'},
  stdio:['ignore',processLog.fd,processLog.fd]
});
let spawnError;
child.on('error',e=>{spawnError=e;});
let socket,sequence=0,stage='launch',report={ok:false};
const pending=new Map(),events=[],requests=[];
function call(method,params={},timeoutMs=30000){
  return new Promise((resolve,reject)=>{
    const id=++sequence,timeout=setTimeout(()=>{pending.delete(id);reject(Error(method+' timed out'));},timeoutMs);
    pending.set(id,{resolve,reject,timeout});
    try{socket.send(JSON.stringify({id,method,params}));}
    catch(error){clearTimeout(timeout);pending.delete(id);reject(error);}
  });
}
async function evaluate(expression,timeout=30000){
  const r=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true},timeout);
  if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description??r.exceptionDetails.text);
  return r.result.value;
}
async function waitFor(expression,label,duration=120000){
  const deadline=Date.now()+duration;
  let last;
  while(Date.now()<deadline){
    try{last=await evaluate(expression,15000);if(last)return last;}catch(e){last=String(e);}
    if(child.exitCode!==null)throw Error('SurV exited during '+label);
    await sleep(300);
  }
  throw Error(label+' timed out: '+JSON.stringify(last));
}
try{
  let page, lastTargets=[], lastDiscoveryError;
  const deadline=Date.now()+60000;
  while(Date.now()<deadline&&!page){
    if(spawnError)throw spawnError;
    if(child.exitCode!==null)throw Error('SurV exited before WebView2 startup');
    try{
      const targets=await(await fetch('http://127.0.0.1:'+port+'/json/list',{signal:AbortSignal.timeout(3000)})).json();
      lastTargets=targets.map(({id,type,url,title})=>({id,type,url,title}));
      page=targets.find(t=>t.webSocketDebuggerUrl&&['page','webview'].includes(t.type)&&/^https?:\/\/tauri\.localhost(?:\/|$)/.test(t.url));
    }catch(error){lastDiscoveryError=String(error);}
    if(!page)await sleep(300);
  }
  assert.ok(page,'No packaged WebView2 page found: '+JSON.stringify({lastTargets,lastDiscoveryError,port}));
  socket=new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('CDP connection timed out')),10000);
    socket.addEventListener('open',()=>{clearTimeout(timer);resolve();},{once:true});
    socket.addEventListener('error',()=>{clearTimeout(timer);reject(Error('CDP connection failed'));},{once:true});
  });
  socket.addEventListener('message',event=>{
    const m=JSON.parse(event.data);
    if(m.id){const p=pending.get(m.id);if(!p)return;clearTimeout(p.timeout);pending.delete(m.id);if(m.error)p.reject(Error(JSON.stringify(m.error)));else p.resolve(m.result);}
    else{
      if(m.method==='Network.requestWillBeSent'&&requests.length<5000)requests.push(m.params.request.url);
      if(['Runtime.exceptionThrown','Log.entryAdded','Network.loadingFailed'].includes(m.method)&&events.length<1000)events.push(m);
    }
  });
  socket.addEventListener('close',()=>{for(const p of pending.values()){clearTimeout(p.timeout);p.reject(Error('WebView2 disconnected'));}pending.clear();});
  await call('Page.enable');await call('Runtime.enable');await call('Log.enable');await call('Network.enable');
  stage='local startup';
  await call('Page.addScriptToEvaluateOnNewDocument',{source:`
    if(!localStorage.getItem('space-graphics-settings'))localStorage.setItem('space-graphics-settings',JSON.stringify({quality:'low',exposureMode:'auto',performanceOverlay:false}));
  `});
  await call('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
  await call('Page.reload');
  await waitFor("document.readyState!=='loading' && !!window.__TAURI__?.window",'local app bridge');
  const origin=await evaluate('location.origin');
  assert.match(origin,/^https?:\/\/tauri\.localhost$/);
  stage='local assets and native IPC';
  const local=await evaluate(`(async()=>{
    const response=await fetch(new URL('/assets/aurora-integral-v1.bin',location.href));
    let registrations=0;
    if(navigator.serviceWorker){try{registrations=(await navigator.serviceWorker.getRegistrations()).length;}catch(error){if(error.name!=='SecurityError')throw error;}}
    return {lutOk:response.ok,lutBytes:(await response.arrayBuffer()).byteLength,registrations,
      controlled:!!navigator.serviceWorker?.controller,manifest:!!document.querySelector('link[rel="manifest"]'),
      fullscreen:await window.__TAURI__.window.getCurrentWindow().isFullscreen()};
  })()`);
  assert.ok(local.lutOk&&local.lutBytes>0,'Missing packaged LUT');
  assert.equal(local.registrations,0);assert.equal(local.controlled,false);
  assert.equal(local.manifest,false);assert.equal(local.fullscreen,false);
  stage='first rendered frame';
  await waitFor("!document.querySelector('.startup-screen') && document.querySelector('#space-canvas')?.dataset.ready==='true'",'galaxy frame',300000);
  const canvas=await evaluate("(()=>{const c=document.querySelector('#space-canvas');return {width:c.width,height:c.height,title:document.title};})()");
  assert.ok(canvas.width>0&&canvas.height>0);
  stage='native fullscreen';
  const button="document.querySelector('.fullscreen-button')";
  await waitFor(button+" && !"+button+".disabled",'fullscreen button');
  await evaluate(button+'.click()');
  await waitFor(button+".getAttribute('aria-pressed')==='true' && !"+button+".disabled",'fullscreen enter');
  assert.equal(await evaluate('window.__TAURI__.window.getCurrentWindow().isFullscreen()'),true);
  await evaluate(button+'.click()');
  await waitFor(button+".getAttribute('aria-pressed')==='false' && !"+button+".disabled",'fullscreen exit');
  assert.equal(await evaluate('window.__TAURI__.window.getCurrentWindow().isFullscreen()'),false);
  stage='settings reload';
  await evaluate("localStorage.setItem('surv-desktop-smoke','persisted')");
  await call('Page.reload');
  await waitFor("document.readyState!=='loading' && localStorage.getItem('surv-desktop-smoke')==='persisted'",'settings after reload');
  const external=requests.filter(raw=>{try{const u=new URL(raw);return ['http:','https:'].includes(u.protocol)&&![origin,'http://ipc.localhost','https://ipc.localhost'].includes(u.origin);}catch{return true;}});
  assert.deepEqual(external,[],'Unexpected external HTTP requests');
  report={ok:true,origin,local,canvas,external,requests:requests.length};
  console.log('PASS: packaged WebView2 local assets, galaxy frame, native fullscreen and settings reload');
}catch(error){report={ok:false,stage,error:String(error),requests:requests.slice(-100),events:events.slice(-100)};throw error;}
finally{
  await writeFile(join(output,'report.json'),JSON.stringify(report,null,2));
  socket?.close();
  if(child.exitCode===null&&!spawnError)child.kill();
  await sleep(1000);
  await processLog.close();
  await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:250}).catch(()=>{});
}
