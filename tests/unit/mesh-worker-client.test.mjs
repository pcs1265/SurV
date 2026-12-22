import test from 'node:test';
import assert from 'node:assert/strict';
import {createMeshWorkerClient} from '../../src/engine/streaming/mesh-worker-client.ts';
const asset={kind:'asset',url:'https://example.test/triangle.bin',vertexCount:3,indexCount:3,radiusMeters:2};
const data={kind:'triangles',positions:new Float32Array(9),indices:new Uint32Array([0,1,2]),normals:new Float32Array(9)};
class FakeWorker{
 messages=[];listeners=new Map();terminated=false;
 addEventListener(type,fn){this.listeners.set(type,fn);}
 postMessage(message){this.messages.push(message);}
 terminate(){this.terminated=true;}
 emit(type,data){this.listeners.get(type)?.({data});}
}
test('worker is lazy, transfers returned arrays, and acknowledges cancellation before settling',async()=>{
 const worker=new FakeWorker();let created=0;
 const client=createMeshWorkerClient(()=>{created++;return worker});
 assert.equal(created,0);
 const a=new AbortController(),b=new AbortController();
 const first=client.load(asset,a.signal),second=client.load(asset,b.signal);
 assert.equal(created,1);assert.equal(worker.messages.length,2);
 const firstId=worker.messages[0].id,secondId=worker.messages[1].id;
 let settled=false;const rejected=assert.rejects(first,{name:'AbortError'}).then(()=>settled=true);
 a.abort();await Promise.resolve();assert.equal(settled,false);
 assert.deepEqual(worker.messages[2],{id:firstId,cancel:true});
 worker.emit('message',{id:firstId,data});await rejected;
 worker.emit('message',{id:secondId,data});assert.equal(await second,data);
 client.reset();assert.equal(worker.terminated,true);
});
test('reset rejects old work and ignores old worker messages after replacement',async()=>{
 const workers=[];const client=createMeshWorkerClient(()=>{const w=new FakeWorker();workers.push(w);return w});
 const first=client.load(asset,new AbortController().signal);
 const rejected=assert.rejects(first,{name:'AbortError'});client.reset();await rejected;
 const next=client.load(asset,new AbortController().signal);
 const id=workers[1].messages[0].id;
 workers[0].emit('message',{id,data:{...data,positions:new Float32Array(0)}});
 workers[1].emit('message',{id,data});assert.equal(await next,data);client.reset();
});
