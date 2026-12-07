import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createFrameCompletion} from '../../src/frame-completion.ts';
import {createFrameQuality} from '../../src/frame-quality.ts';

// A deterministic WebGL fence/RAF double; no GPU timing assertions on CI.
function withFrameClock(run) {
  const originals = ['requestAnimationFrame','cancelAnimationFrame','performance'].map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]);
  let now=0,next=0;const callbacks=new Map();
  const install=(key,value)=>Object.defineProperty(globalThis,key,{configurable:true,value});
  install('requestAnimationFrame',callback=>{callbacks.set(++next,callback);return next;});
  install('cancelAnimationFrame',id=>callbacks.delete(id));
  install('performance',{now:()=>now});
  try {
    run({
      tick(time){now=time;const queued=[...callbacks.values()];callbacks.clear();for(const cb of queued)cb(time);},
      setTime(time){now=time;},
      get pending(){return callbacks.size;},
    });
  } finally {
    for(const [key,descriptor] of originals){
      if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];
    }
  }
}
function fakeFences(){
  let id=0;
  const gl={SYNC_GPU_COMMANDS_COMPLETE:1,TIMEOUT_EXPIRED:2,WAIT_FAILED:3,ALREADY_SIGNALED:4,
    lost:false,failFence:false,wait:2,deleted:[],flushes:0,
    isContextLost(){return this.lost;},
    fenceSync(){return this.failFence?null:{id:++id};},
    clientWaitSync(sync,flags,timeout){assert.equal(flags,0);assert.equal(timeout,0);return this.wait;},
    deleteSync(sync){this.deleted.push(sync.id);},
    flush(){this.flushes++;}
  };
  return gl;
}
test('frame completion limits queued observation work and polls without blocking',()=>withFrameClock(clock=>{
  const gl=fakeFences(),tracker=createFrameCompletion(gl);
  assert.equal(tracker.canSubmitObservation(0),true);
  tracker.submit(true);tracker.submit(true);
  assert.equal(gl.flushes,2);assert.equal(clock.pending,1);
  assert.equal(tracker.canSubmitObservation(0),false);
  assert.equal(tracker.snapshot().deferred,1);
  gl.wait=gl.ALREADY_SIGNALED;clock.tick(300);
  assert.equal(tracker.snapshot().pending,0);
  assert.equal(tracker.snapshot().latency,300);
  assert.equal(tracker.canSubmitObservation(300),true);
  tracker.submit(true);clock.tick(600);
  assert.equal(tracker.snapshot().fps,1000/300);
  clock.setTime(3000);assert.equal(tracker.snapshot().fps,undefined);
  assert.equal(gl.deleted.length,3);
  tracker.reset();assert.equal(clock.pending,0);
}));
test('high refresh allows a third observation in flight',()=>withFrameClock(()=>{
  const tracker=createFrameCompletion(fakeFences());
  tracker.submit(false);
  tracker.submit(false);
  assert.equal(tracker.canSubmitObservation(0),false);
  assert.equal(tracker.canSubmitObservation(0,true),true);
  tracker.submit(false);
  assert.equal(tracker.canSubmitObservation(0,true),false);
  tracker.reset();
}));
test('fence failure, context loss, tracked-frame cap and metric reset release resources',()=>withFrameClock(clock=>{
  const gl=fakeFences(),tracker=createFrameCompletion(gl);
  for(let i=0;i<17;i++)tracker.submit(true);
  assert.equal(tracker.snapshot().pending,16);assert.equal(tracker.snapshot().skipped,1);
  tracker.resetMetrics();assert.equal(tracker.snapshot().skipped,0);
  gl.wait=gl.ALREADY_SIGNALED;clock.tick(100);
  assert.equal(tracker.snapshot().latency,undefined);assert.equal(gl.deleted.length,16);
  gl.wait=gl.WAIT_FAILED;tracker.submit(true);clock.tick(200);
  assert.equal(tracker.snapshot().available,false);
  tracker.submit(true);assert.equal(tracker.snapshot().pending,0);
  tracker.reset();gl.failFence=true;tracker.submit(true);assert.equal(tracker.snapshot().available,false);
  tracker.reset();gl.failFence=false;tracker.submit(false);gl.lost=true;clock.tick(300);
  assert.equal(tracker.snapshot().pending,0);assert.equal(clock.pending,0);assert.equal(gl.deleted.length,17);
}));
test('adaptive quality reduces on overload, recovers on stable frames and resets after context loss',()=>withFrameClock(clock=>{
  const gl={getExtension:()=>null,isContextLost:()=>false};
  const quality=createFrameQuality(gl);
  let now=0;
  function draw(interval=16,delay=0,work=0,slow=false){
    now+=interval;clock.setTime(now);
    const frame=quality.begin(now,now-delay,slow,true);
    frame.beginPost();clock.setTime(now+work);frame.end();
    return frame.detail;
  }
  assert.equal(draw(),.66);
  assert.equal(draw(80,80),.4);
  for(let i=0;i<400;i++)draw();
  assert.equal(draw(),1);
  assert.deepEqual(quality.getGpuTiming(),{supported:false,timing:undefined});
  quality.reset(true,true);
  assert.equal(draw(),.4);
  for(let i=0;i<80;i++)draw(100,0,0,true);
  // Intentional playback gaps must not themselves trigger overload.
  assert.equal(draw(100,0,0,true),1);
}));
test('GPU timing separates scene and post work and ignores disjoint results',()=>withFrameClock(clock=>{
  const timer={TIME_ELAPSED_EXT:1,GPU_DISJOINT_EXT:2};
  const gl={QUERY_RESULT_AVAILABLE:3,QUERY_RESULT:4,ready:false,disjoint:false,queries:[],deleted:[],begun:[],ended:0,
    getExtension:()=>timer,isContextLost:()=>false,
    createQuery(){const q={duration:this.queries.length%2===0?9e6:3e6};this.queries.push(q);return q;},
    beginQuery(type,q){assert.equal(type,1);this.begun.push(q);},endQuery(){this.ended++;},
    getQueryParameter(q,key){return key===3?this.ready:q.duration;},
    getParameter(){return this.disjoint;},deleteQuery(q){this.deleted.push(q);}
  };
  const quality=createFrameQuality(gl,true);
  const frame=quality.begin(0,0,false,true);assert.equal(frame.detail,.52);
  frame.beginPost();frame.end();
  assert.equal(gl.begun.length,2);assert.equal(gl.ended,2);
  assert.equal(quality.getGpuTiming().timing,undefined);
  gl.ready=true;
  assert.deepEqual(quality.getGpuTiming().timing,{level:3,total:12,scene:9,post:3,frameTime:0});
  assert.equal(gl.deleted.length,2);
  clock.setTime(16);const next=quality.begin(16,16,false,false);next.end();
  gl.disjoint=true;assert.equal(quality.getGpuTiming().timing,undefined);
  gl.disjoint=false;gl.ready=false;
  const active=quality.begin(32,32,false,true);active.end();quality.reset();
  assert.equal(gl.deleted.length,4);
}));

test('observation resolution uses recent GPU work and ignores reused captures',()=>withFrameClock(clock=>{
  const timer = {TIME_ELAPSED_EXT:1,GPU_DISJOINT_EXT:2};
  const gl = {
    QUERY_RESULT_AVAILABLE:3, QUERY_RESULT:4, duration:12e6,
    getExtension:()=>timer, isContextLost:()=>false,
    createQuery(){return {duration:this.duration};},
    beginQuery(){}, endQuery(){}, deleteQuery(){}, getParameter(){return false;},
    getQueryParameter(query,key){return key===this.QUERY_RESULT_AVAILABLE?true:query.duration;},
  };
  const quality = createFrameQuality(gl);
  function draw(time, adaptive, reused = false){
    clock.setTime(time);
    const frame = quality.begin(time,time,false,false,adaptive);
    frame.end(reused);
    return frame.renderScale;
  }
  assert.equal(draw(0,true),1);
  gl.duration = 2e6;
  assert.equal(draw(16,true,true),.75);
  assert.equal(draw(32,false),1);
  gl.duration = 6e6;
  for(let i=3;i<110;i++) assert.equal(draw(i*16,true),.75);
  gl.duration = 2e6;
  for(let i=110;i<200;i++) draw(i*16,true,true);
  assert.equal(draw(3200,true),.75);
  for(let i=201;i<291;i++) draw(i*16,true);
  assert.equal(draw(4656,true),.8);
}));
