import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createFrameCompletion} from '../../src/frame-completion.ts';
import {createFrameProfiler} from '../../src/frame-quality.ts';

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
test('GPU profiling does not require the timer extension',()=>{
  const gl={getExtension:()=>null,isContextLost:()=>false};
  const profiler=createFrameProfiler(gl),frame=profiler.begin(0);
  frame.beginPost();frame.end();
  assert.deepEqual(profiler.getGpuTiming(),{supported:false,timing:undefined});
});
test('GPU timing separates scene and post work and ignores disjoint results',()=>{
  const timer={TIME_ELAPSED_EXT:1,GPU_DISJOINT_EXT:2};
  const gl={QUERY_RESULT_AVAILABLE:3,QUERY_RESULT:4,ready:false,disjoint:false,queries:[],deleted:[],begun:[],ended:0,
    getExtension:()=>timer,isContextLost:()=>false,
    createQuery(){const q={duration:this.queries.length%2===0?9e6:3e6};this.queries.push(q);return q;},
    beginQuery(type,q){assert.equal(type,1);this.begun.push(q);},endQuery(){this.ended++;},
    getQueryParameter(q,key){return key===3?this.ready:q.duration;},
    getParameter(){return this.disjoint;},deleteQuery(q){this.deleted.push(q);}
  };
  const profiler=createFrameProfiler(gl);
  const frame=profiler.begin(0);
  frame.beginPost();frame.end();
  assert.equal(gl.begun.length,2);assert.equal(gl.ended,2);
  assert.equal(profiler.getGpuTiming().timing,undefined);
  gl.ready=true;
  assert.deepEqual(profiler.getGpuTiming().timing,{total:12,scene:9,post:3,frameTime:0});
  assert.equal(gl.deleted.length,2);
  const next=profiler.begin(16);next.end();
  gl.disjoint=true;assert.equal(profiler.getGpuTiming().timing,undefined);
  gl.disjoint=false;gl.ready=false;
  const active=profiler.begin(32);active.end();profiler.reset();
  assert.equal(gl.deleted.length,4);
});


test('the third high-refresh queue slot is reserved for visible frames',()=>withFrameClock(clock=>{
  const gl=fakeFences(),tracker=createFrameCompletion(gl);
  assert.equal(tracker.canScheduleBackgroundWork(0),true);
  tracker.submit(false);tracker.submit(false);
  assert.equal(tracker.canSubmitObservation(8,true),true);
  assert.equal(tracker.canScheduleBackgroundWork(8),false);
  gl.wait=gl.ALREADY_SIGNALED;clock.tick(16);
  assert.equal(tracker.canScheduleBackgroundWork(16),true);
  tracker.reset();
}));
