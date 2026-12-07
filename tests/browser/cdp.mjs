// Minimal test-only Chromium DevTools transport using Node 22's WebSocket.
// No browser automation code or dependencies are shipped with the app.
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

export async function launchBrowser({ chrome, log, gpu = true }) {
  const profile = await mkdtemp(join(tmpdir(), 'surv-browser-'));
  const output = await open(log, 'w');
  const args = ['--headless','--no-sandbox','--disable-dev-shm-usage',
    '--no-first-run','--no-default-browser-check','--remote-debugging-port=0',
    '--user-data-dir='+profile,'--window-size=640,480','about:blank'];
  if (gpu) args.push('--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader');
  else args.push('--disable-webgl');
  const process = spawn(chrome,args,{stdio:['ignore',output.fd,output.fd]});
  let spawnError;
  process.on('error',error=>spawnError=error);
  let socket;
  const pending = new Map();
  let sequence = 0;
  const events=[];
  async function close(){
    socket?.close();
    if(process.exitCode===null&&process.signalCode===null&&!spawnError){
      process.kill('SIGTERM');
      for(let i=0;i<50&&process.exitCode===null&&process.signalCode===null;i++)await sleep(100);
      if(process.exitCode===null&&process.signalCode===null)process.kill('SIGKILL');
    }
    await output.close();
    await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }
  try {
    let port;
    for(let i=0;i<200;i++){
      if(spawnError)throw spawnError;
      if(process.exitCode!==null)throw Error('Chromium exited before DevTools was ready');
      try{port=Number((await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]);if(port)break;}catch{}
      await sleep(100);
    }
    if(!port)throw Error('DevTools port unavailable');
    const pages=await (await fetch('http://127.0.0.1:'+port+'/json/list',{signal:AbortSignal.timeout(10000)})).json();
    const page=pages.find(p=>p.type==='page');
    if(!page)throw Error('No Chromium page target');
    socket=new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>reject(Error('WebSocket connect timed out')),10000);
      socket.addEventListener('open',()=>{clearTimeout(timeout);resolve();},{once:true});
      socket.addEventListener('error',()=>{clearTimeout(timeout);reject(Error('WebSocket connection failed'));},{once:true});
    });
    socket.addEventListener('message',event=>{
      const message=JSON.parse(event.data);
      if(message.id){
        const p=pending.get(message.id);
        if(!p)return;
        clearTimeout(p.timeout);pending.delete(message.id);
        if(message.error)p.reject(Error(JSON.stringify(message.error)));else p.resolve(message.result);
      }else if(['Runtime.exceptionThrown','Runtime.consoleAPICalled','Log.entryAdded','Network.loadingFailed'].includes(message.method)){
        if(events.length<2000)events.push(message);
      }
    });
    socket.addEventListener('close',()=>{
      for(const p of pending.values()){clearTimeout(p.timeout);p.reject(Error('Chromium disconnected'));}
      pending.clear();
    });
    function call(method,params={},timeoutMs=60000){
      return new Promise((resolve,reject)=>{
        const id=++sequence,timeout=setTimeout(()=>{pending.delete(id);reject(Error(method+' timed out'));},timeoutMs);
        pending.set(id,{resolve,reject,timeout});
        try{socket.send(JSON.stringify({id,method,params}));}catch(error){clearTimeout(timeout);pending.delete(id);reject(error);}
      });
    }
    async function evaluate(expression,timeout=60000){
      const result=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true},timeout);
      if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description??result.exceptionDetails.text);
      return result.result.value;
    }
    await call('Page.enable');await call('Runtime.enable');await call('Log.enable');await call('Network.enable');
    return {call,evaluate,events,close};
  } catch(error){await close();throw error;}
}
