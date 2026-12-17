import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { launchBrowser } from './cdp.mjs';

const chrome=process.env.CHROME_BIN;
const base=process.env.SURV_TEST_URL??'http://127.0.0.1:4173/';
const output=process.env.SURV_TEST_RESULTS??'test-results/application';
const mode=process.env.SURV_TEST_MODE??'gpu';
const preferences={exposureMode:'hdr',exposureEV:0,performanceOverlay:true};
const legacyQuality={renderScale:100,atmosphere:'high',galaxyVolume:'full',antialias:'on',bloom:true,cloudDetail:true};
const visible=selector=>`(()=>{const e=document.querySelector(${JSON.stringify(selector)});return !!e&&e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden'&&!e.closest('[inert]');})()`;

test('production application navigation and rendering', {timeout:900000}, async()=>{
  assert.ok(chrome,'Set CHROME_BIN to a Chromium executable');
  await mkdir(output,{recursive:true});
  const browser=await launchBrowser({chrome,log:join(output,'chromium.log'),gpu:mode==='gpu'});
  const {call,evaluate}=browser;
  const report={mode,settings:preferences,scenes:[],checks:[]};
  let stage='launch';
  try{
    await call('Emulation.setDeviceMetricsOverride',{width:640,height:480,deviceScaleFactor:1,mobile:false});
    await call('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
    await call('Page.addScriptToEvaluateOnNewDocument',{source:`
      if (!localStorage.getItem('space-graphics-settings')) localStorage.setItem('space-graphics-settings',${JSON.stringify(JSON.stringify({...preferences,...legacyQuality}))});
    `});
    async function waitFor(expression, label, timeout=180000, allowError=false){
      const end=performance.now()+timeout;
      let state;
      do{
        try { state=await evaluate(`({ok:Boolean(${expression}),error:(()=>{const e=document.querySelector('.error-page:not([hidden])');return e&&e.getClientRects().length?e.innerText+'\\n'+(e.querySelector('pre')?.textContent??''):''})(),status:document.querySelector('.startup-label')?.textContent??document.querySelector('.flight-status')?.textContent??'',title:document.title})`); } catch(error) {
          if(!/Execution context|Cannot find context|Inspected target navigated/.test(String(error)))throw error;
          await sleep(300);continue;
        }
        if(state.error&&!allowError)throw Error(label+': '+state.error);
        if(state.ok)return;
        await sleep(300);
      }while(performance.now()<end);
      throw Error(label+' timed out: '+JSON.stringify(state));
    }
    async function click(selector){
      await waitFor(visible(selector),selector);
      // Interact with the real DOM/React handler. Scroll into view for narrow
      // panels, but never bypass inert/disabled controls.
      await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(e.disabled)throw Error('disabled control');e.scrollIntoView({block:'nearest'});e.click();})()`);
    }
    async function go(hash){await evaluate('location.hash='+JSON.stringify(hash));}
    async function checkGalaxyFlight(hash, returning=false){
      await call('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
      const moved=await evaluate(`new Promise(resolve=>{
        const deadline=performance.now()+120000;
        const direction=${returning ? 1 : -1};
        let first;
        location.hash=${JSON.stringify(hash)};
        function sample(){
          const layer=document.querySelector('.galaxy-markers');
          const marker=layer?.querySelector('.galaxy-marker[data-flight-destination]:not([hidden])');
          if(marker&&!layer.closest('[hidden]')&&getComputedStyle(layer).visibility==='visible'){
            const opacity=Number(layer.style.getPropertyValue('--galaxy-marker-opacity'));
            const pose=marker.style.transform;
            first??={opacity,pose};
            if(opacity>0&&opacity<1&&(opacity-first.opacity)*direction>0&&pose!==first.pose){
              resolve(true);
              return;
            }
          }
          if(performance.now()>=deadline)resolve(false);
          else requestAnimationFrame(sample);
        }
        requestAnimationFrame(sample);
      })`,130000);
      await call('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
      assert.ok(moved,'the destination marker moves and catalog markers fade in the flight direction');
    }
    async function openMenu(name){
      const selector='button[aria-controls="explorer-'+name+'"]';
      if(!await evaluate(visible('#explorer-'+name)))await click(selector);
      await waitFor(visible('#explorer-'+name),'menu '+name);
    }
    async function sceneReady(title, target){
      await waitFor(`!document.querySelector('.startup-screen')&&document.querySelector('#space-canvas')?.dataset.ready==='true'&&document.querySelector('#explorer-title')?.textContent===${JSON.stringify(title)}&&!document.querySelector('.flight-status')?.textContent&&${visible('.explorer')}`,'scene '+title,300000);
      if(target)await waitFor(`document.querySelector('#explorer-target-title')?.textContent===${JSON.stringify(target)}`,'target '+target);
      await waitFor(`document.querySelector('.performance-overlay .graphics-panel-heading button')?.disabled===false`,'performance snapshot');
      await sleep(700);
    }
    async function screenshot(name,canvasOnly=false){
      let clip;
      if(canvasOnly){
        clip=await evaluate(`(()=>{const c=document.querySelector('#space-canvas'),r=c.getBoundingClientRect();const style=document.createElement('style');style.id='surv-test-capture';style.textContent='.explorer,.topbar{visibility:hidden!important}';document.head.append(style);return {x:Math.max(0,r.x),y:Math.max(0,r.y),width:Math.min(r.width,innerWidth-r.x),height:Math.min(r.height,innerHeight-r.y),scale:1};})()`);
      }
      try{
        await sleep(200);
        const {data}=await call('Page.captureScreenshot',{format:'png',fromSurface:true,captureBeyondViewport:false,...(clip?{clip}:{})});
        await writeFile(join(output,name+'.png'),Buffer.from(data,'base64'));
        return data;
      }finally{
        if(canvasOnly)await evaluate("document.getElementById('surv-test-capture')?.remove()");
      }
    }
    async function pixelStats(a,b=a){
      return evaluate(`(async()=>{async function pixels(data){const img=new Image();img.src='data:image/png;base64,'+data;await img.decode();const c=document.createElement('canvas');c.width=img.width;c.height=img.height;const ctx=c.getContext('2d');ctx.drawImage(img,0,0);return {w:c.width,h:c.height,data:ctx.getImageData(0,0,c.width,c.height).data};}const a=await pixels(${JSON.stringify(a)}),b=await pixels(${JSON.stringify(b)});if(a.w!==b.w||a.h!==b.h)throw Error('image size changed');let sum=0,peak=0,lit=0,error=0,changed=0;for(let i=0;i<a.data.length;i+=4){let max=0;for(let c=0;c<3;c++){const v=a.data[i+c],d=Math.abs(v-b.data[i+c]);sum+=v;peak=Math.max(peak,v);error+=d;max=Math.max(max,d);}if(Math.max(a.data[i],a.data[i+1],a.data[i+2])>8)lit++;if(max>8)changed++;}return {width:a.w,height:a.h,mean:sum/(a.w*a.h*3),peak,lit,mae:error/(a.w*a.h*3),changedFraction:changed/(a.w*a.h)};})()`);
    }
    async function record(name,sceneOnly=true){
      // Scene transitions reset performanceFrame asynchronously. A visible
      // target heading does not imply the overlay has its next sample yet.
      let rows;
      const deadline=performance.now()+60000;
      do {
        rows=await evaluate(`Object.fromEntries([...document.querySelectorAll('.performance-overlay dt')].map(e=>[e.textContent,e.nextElementSibling.textContent]))`);
        if(['드로 콜 장면 / HDR','삼각형 / 점','텍스처 / 지오메트리'].every(key=>rows[key]&&!rows[key].includes('—')))break;
        if(performance.now()>=deadline)throw Error('performance telemetry unavailable for '+name);
        await sleep(250);
      }while(true);
      const canvas=await evaluate(`(()=>{const c=document.querySelector('#space-canvas');return {width:c.width,height:c.height,clientWidth:c.clientWidth,clientHeight:c.clientHeight};})()`);
      assert.ok(canvas.width>0&&canvas.height>0);
      assert.equal(canvas.width,Math.max(1,Math.floor(canvas.clientWidth*.75)));
      assert.equal(canvas.height,Math.max(1,Math.floor(canvas.clientHeight*.75)));
      assert.ok(rows['드로 콜 장면 / HDR']&&!rows['드로 콜 장면 / HDR'].includes('—'),'missing draw-call telemetry');
      const image=await screenshot(name,sceneOnly);
      const pixels=await pixelStats(image);
      assert.ok(pixels.peak>24&&pixels.lit>0&&pixels.peak-pixels.mean>5,'blank/flat scene '+name);
      report.scenes.push({name,hash:await evaluate('location.hash'),canvas,rows,pixels});
      console.log('SCENE',name,JSON.stringify({canvas,pixels,draws:rows['드로 콜 장면 / HDR'],resources:rows['텍스처 / 지오메트리']}));
      return image;
    }
    const started=performance.now();
    if(mode==='no-webgl'){
      for(const hash of ['#galaxy','#system/orion/planet/selene','#system/noctis/black-hole/observe']){
        stage=hash;
        const url=new URL(base);url.searchParams.set('test-route',hash.slice(1));url.hash=hash;
        await call('Page.navigate',{url:url.href});
        await waitFor(`location.href===${JSON.stringify(url.href)}&&${visible('.error-screen')}`,hash,60000,true);
        assert.match(await evaluate("document.querySelector('.error-screen h1').textContent"),/그래픽 연결을 시작하지 못했습니다/);
        await screenshot('unavailable-'+hash.split('/').at(-1).replace('#',''));
        report.checks.push(hash+' unavailable');
      }
      return;
    }

    await call('Page.navigate',{url:base+'#galaxy'});
    stage='galaxy startup';
    await sceneReady('은하 지도');
    report.startupMs=performance.now()-started;
    assert.equal(await evaluate(`(()=>{
      const field=document.querySelector('.galaxy-field').getBoundingClientRect();
      const canvas=document.querySelector('#space-canvas').getBoundingClientRect();
      const stage=document.querySelector('.explorer-stage').getBoundingClientRect();
      return field.top===canvas.top&&field.bottom===canvas.bottom&&field.top<stage.top&&field.bottom>stage.bottom;
    })()`),true,'galaxy markers extend through the HUD to the canvas bounds');
    const initial=await record('galaxy');
    stage='observation display toggle';
    await click('.display-toggle');
    await waitFor(visible('.explorer[data-immersive="true"]'),'immersive mode');
    assert.equal(await evaluate(visible('.galaxy-marker[aria-pressed="true"] .marker-callout')),false);
    assert.equal(await evaluate(visible('.explorer-bar')),false);
    await call('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape'});
    await call('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape'});
    await waitFor(visible('.explorer-bar'),'restore controls');
    await waitFor(visible('.galaxy-marker[aria-pressed="true"] .marker-callout'),'restore labels');
    report.checks.push('immersive mode and Escape');
    stage='galaxy zoom and reset';
    await openMenu('camera');
    await click('#explorer-camera button[aria-label="확대"]');
    await sleep(1500);
    const zoom=await record('galaxy-zoom');
    const changed=await pixelStats(initial,zoom);
    assert.ok(changed.mae>.1,'zoom did not visibly change the scene');
    await click('#explorer-camera button[aria-label="시점 초기화"]');
    await sleep(1500);
    const reset=await record('galaxy-reset');
    const difference=await pixelStats(initial,reset);
    // Pixel similarity is diagnostic; deterministic camera reset is covered by unit tests.
    if(difference.mae>1||difference.changedFraction>.02)console.log('Galaxy reset image changed',JSON.stringify(difference));
    report.checks.push({galaxyReset:difference,zoom:changed});

    stage='settings persistence';
    await openMenu('settings');
    const graphicsEntry='#explorer-settings button[aria-controls="explorer-graphics"]';
    const graphicsBack='#explorer-graphics button[aria-controls="explorer-settings"]';
    assert.equal(await evaluate(visible('#explorer-graphics')),false);
    await click(graphicsEntry);
    await waitFor(visible('#explorer-graphics'),'graphics submenu');
    assert.equal(await evaluate(visible('#explorer-settings')),false);
    const preset='#explorer-graphics select[name="graphics-preset"]';
    const exposure='#explorer-graphics select[name="exposure-mode"]';
    const resolution='#explorer-graphics select[name="render-scale"]';
    const qualityValue=field=>`JSON.parse(localStorage.getItem('space-graphics-settings')).quality.${field}`;
    const selected=selector=>`document.querySelector(${JSON.stringify(selector)}).value`;
    const canvasScale=ratio=>`document.querySelector('#space-canvas').width===Math.floor(document.querySelector('#space-canvas').clientWidth*${ratio})`;
    async function select(selector,value){
      await waitFor(visible(selector),selector);
      await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    }
    assert.equal(await evaluate(selected(preset)),'medium');
    assert.equal(await evaluate(selected(exposure)),'hdr');
    await select(preset,'low');
    await waitFor(`${qualityValue('renderScale')}===50&&${canvasScale(.5)}`,'low quality');
    await click('.graphics-quality-details summary');
    await select(resolution,'90');
    await waitFor(`${qualityValue('renderScale')}===90&&${canvasScale(.9)}&&${selected(preset)}==='custom'`,'custom resolution');
    await click('#explorer-graphics input[name="bloom"]');
    await waitFor(`${qualityValue('bloom')}===true`,'custom bloom persisted');
    await select(preset,'medium');
    await waitFor(`${qualityValue('renderScale')}===75&&${canvasScale(.75)}`,'medium quality restored');
    await select(exposure,'manual');
    await waitFor("JSON.parse(localStorage.getItem('space-graphics-settings')).exposureMode==='manual'",'manual exposure persisted');
    await waitFor(visible('#explorer-graphics input[type="range"]'),'exposure compensation');
    await select(exposure,'hdr');
    await waitFor("JSON.parse(localStorage.getItem('space-graphics-settings')).exposureMode==='hdr'",'HDR exposure restored');
    await click(graphicsBack);
    await waitFor(visible('#explorer-settings'),'return to menu');
    await click(graphicsEntry);
    await waitFor(visible('#explorer-graphics'),'reopen graphics submenu');
    assert.equal(await evaluate(selected(preset)),'medium');
    await call('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape'});
    await call('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape'});
    await waitFor(visible('#explorer-settings'),'Escape returns to menu');
    report.checks.push('graphics submenu, manual presets, custom quality and exposure persistence');

    stage='scale flight markers';
    await call('Emulation.setDeviceMetricsOverride',{width:360,height:320,deviceScaleFactor:1,mobile:false});
    await checkGalaxyFlight('#system/orion/orbits');
    await sceneReady('궤도 지도');
    await checkGalaxyFlight('#galaxy',true);
    await call('Emulation.setDeviceMetricsOverride',{width:640,height:480,deviceScaleFactor:1,mobile:false});
    await sceneReady('은하 지도');
    report.checks.push('marker motion and opacity during departure and return');
    stage='search and catalog';
    await openMenu('directory');
    await evaluate(`(()=>{const e=document.querySelector('#explorer-directory input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'ORI');e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await waitFor("document.querySelectorAll('.explorer-results button').length===1",'catalog search filter');
    await click('.explorer-results button');
    await openMenu('target');
    await click('#explorer-target .details-link');
    await waitFor(visible('.catalog'),'catalog');
    assert.equal(await evaluate("document.querySelectorAll('.planet-card').length"),4);
    await screenshot('catalog');

    stage='rocky planet';
    await click('.planet-card[href="#system/orion/planet/selene"]');
    await sceneReady('행성 관측','셀레네');
    await record('planet-selene');
    stage='planet details and history';
    await openMenu('target');
    await click('#explorer-target .details-link');
    await waitFor(visible('.dossier'),'planet details');
    assert.equal(await evaluate("document.querySelector('.dossier h1').textContent"),'셀레네');
    await screenshot('planet-details');
    await evaluate('history.back()');
    await sceneReady('행성 관측','셀레네');
    await record('planet-return');
    report.checks.push('catalog, details and browser history');
    for(const [id,name] of [['vesper','베스퍼'],['nereid','네레이드'],['eira','에이라']]){
      stage='planet '+id;
      await go('#system/orion/planet/'+id);await sceneReady('행성 관측',name);await record('planet-'+id);
    }
    stage='satellite surfaces';
    for(const [id,name] of [['selene-moon-1','셀레네 I'],['nereid-moon-2','네레이드 II']]){
      await go('#system/orion/moon/'+id);await sceneReady('위성 관측',name);await record(id);
    }
    stage='orbit map';
    await go('#system/orion/orbits');await sceneReady('궤도 지도');await record('orbits');
    stage='minor bodies';
    await go('#system/orion/minor/asteroid-1');await sceneReady('소행성 관측','라온');await record('asteroid');
    await go('#system/orion/minor/comet-1');await sceneReady('혜성 관측','미리내');await record('comet');
    stage='stellar surface';
    await go('#system/orion/star/observe');await sceneReady('항성 관측');await record('star');
    stage='binary system';
    await go('#system/s064/orbits');await sceneReady('궤도 지도');await record('binary-orbits');
    await go('#system/s064/star/star-b/observe');await sceneReady('항성 관측');await record('binary-companion');
    stage='black hole';
    await go('#system/noctis/black-hole/observe');await sceneReady('블랙홀 관측');await record('black-hole');
    stage='galaxy return';
    await go('#galaxy');await sceneReady('은하 지도');await record('galaxy-return');
    assert.equal(await evaluate("!!document.querySelector('.error-page')"),false);
    report.checks.push('all scene transitions');

    stage='universe clock';
    await openMenu('camera');
    const timer="document.querySelector('#explorer-camera [role=timer]').textContent";
    const rate='#explorer-camera .time-rate select';
    assert.equal(await evaluate(timer),'D+0 00:00:00');
    await select(rate,'604800');
    await click('#explorer-camera button[aria-label="시간 재생"]');
    await waitFor(`!${timer}.startsWith('D+0 ')`,'accelerated day');
    await click('#explorer-camera button[aria-label="시간 일시정지"]');
    const paused=await evaluate(timer);
    await go('#system/s064/orbits');
    await sceneReady('궤도 지도');
    await openMenu('camera');
    assert.equal(await evaluate(timer),paused);
    await click('#explorer-camera button[aria-label="확대"]');
    await sleep(500);
    assert.equal(await evaluate(timer),paused);
    await evaluate('window.beforeClockReload=true');
    await call('Page.reload');
    await waitFor('!window.beforeClockReload','new document');
    await sceneReady('궤도 지도');
    await openMenu('camera');
    assert.equal(await evaluate(timer),paused);
    assert.equal(await evaluate(selected(rate)),'604800');
    await screenshot('simulation-time');
    await click('#explorer-camera .hud-close');
    await call('Emulation.setDeviceMetricsOverride',{width:1080,height:640,deviceScaleFactor:1,mobile:false});
    await waitFor(visible('.explorer-quick-controls .simulation-time'),'desktop clock');
    assert.ok(await evaluate(`document.querySelector('.explorer-bar').getBoundingClientRect().right
      < document.querySelector('.explorer-quick-controls').getBoundingClientRect().left`),'clock clears navigation');
    assert.ok(await evaluate(`document.querySelector('.performance-overlay').getBoundingClientRect().bottom
      < document.querySelector('.explorer-quick-controls').getBoundingClientRect().top`),'controls clear performance overlay');
    await screenshot('simulation-time-desktop');
    report.checks.push('time acceleration, paused camera, system transition and reload');
  }catch(error){
    report.failure={stage,message:error.stack??String(error)};
    console.error('FAILED STAGE',stage,error.message);
    for(const event of browser.events.filter(e=>e.method==='Runtime.exceptionThrown'||e.method==='Log.entryAdded'&&e.params.entry.level==='error').slice(-10))console.error(JSON.stringify(event));
    try{const data=await call('Page.captureScreenshot',{format:'png'});await writeFile(join(output,'failure.png'),Buffer.from(data.data,'base64'));}catch{}
    try{await writeFile(join(output,'failure.html'),await evaluate('document.documentElement.outerHTML'));}catch{}
    throw error;
  }finally{
    await writeFile(join(output,'report.json'),JSON.stringify(report,null,2));
    await writeFile(join(output,'browser-events.json'),JSON.stringify(browser.events,null,2));
    await browser.close();
  }
});
