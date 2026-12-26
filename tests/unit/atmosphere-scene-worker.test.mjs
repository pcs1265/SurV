import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareSceneVolume } from '../../src/engine/atmosphere/scene-volume-client.ts';
import { atmosphereGrid } from '../../src/atmosphere-grid.ts';
class FakeWorker extends EventTarget{
  terminated=0;
  input;
  postMessage(input){this.input=input;}
  terminate(){this.terminated++;}
  reply(data){this.dispatchEvent(new MessageEvent('message',{data}));}
}
test('volume startup worker transfers its result and terminates',async()=>{
  const worker=new FakeWorker(),controller=new AbortController(),input={id:'volume'};
  const pending=prepareSceneVolume(input,controller.signal,()=>worker);
  assert.equal(worker.input,input);
  const atlas={radii:new Float32Array([0,.01])};
  worker.reply({atlas});
  assert.equal(await pending,atlas);
  assert.equal(worker.terminated,1);
  controller.abort();
  assert.equal(worker.terminated,1);
});
test('superseded volume worker cannot publish a stale snapshot',async()=>{
  const worker=new FakeWorker(),controller=new AbortController();
  const pending=prepareSceneVolume({},controller.signal,()=>worker);
  controller.abort();
  worker.reply({atlas:{}});
  await assert.rejects(pending,{name:'AbortError'});
  assert.equal(worker.terminated,1);
});
test('worker failure propagates without a synchronous physical build',async()=>{
  const worker=new FakeWorker(),controller=new AbortController();
  const pending=prepareSceneVolume({},controller.signal,()=>worker);
  worker.reply({error:'unbound continuum'});
  await assert.rejects(pending,/unbound continuum/);
  assert.equal(worker.terminated,1);
});
test('volume-specific angular budget does not alter default atlas resolution',()=>{
  const normal=atmosphereGrid(2000,1),desktop=atmosphereGrid(2000,1,768),mobile=atmosphereGrid(2000,1,512);
  assert.equal(normal.angular,1536);
  assert.equal(desktop.angular,768);
  assert.equal(mobile.angular,512);
  assert.ok(mobile.disk+mobile.limb<desktop.disk+desktop.limb);
});
