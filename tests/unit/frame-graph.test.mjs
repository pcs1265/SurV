import test from 'node:test';
import assert from 'node:assert/strict';
import {createFrameGraph} from '../../src/engine/rendering/graph/frame-graph.ts';
import {createGpuExecutor} from '../../src/engine/rendering/core/gpu-executor.ts';
const operations=out=>Object.fromEntries(['capture','present','annotations','resources'].map(k=>[k,()=>out.push(k)]));
test('foreground frame graph presents before servicing resources',()=>{
 const graph=createFrameGraph(),out=[],ops=operations(out);
 graph.execute(ops);assert.deepEqual(out,['capture','present','annotations','resources']);
 out.length=0;
 assert.throws(()=>graph.execute({...ops,present(){throw Error('lost capture')}}),/lost capture/);
 assert.deepEqual(out,['capture']);
 graph.reset();out.length=0;graph.execute(ops);assert.equal(out.at(-1),'resources');
});
test('executor shares frame backpressure and one optional resource queue',()=>{
 const previousRequest=globalThis.requestAnimationFrame,previousCancel=globalThis.cancelAnimationFrame;
 globalThis.requestAnimationFrame=()=>1;globalThis.cancelAnimationFrame=()=>{};
 let fences=0,deleted=0;
 const gl={SYNC_GPU_COMMANDS_COMPLETE:1,TIMEOUT_EXPIRED:2,WAIT_FAILED:3,isContextLost:()=>false,
   fenceSync:()=>({id:++fences}),flush(){},clientWaitSync:()=>2,deleteSync(){deleted++}};
 try{
   const executor=createGpuExecutor(gl),out=[];
   assert.deepEqual(executor.admit(1,false),{allowBackground:true});
   executor.resources.reconcile([{key:'resource',priority:0,run:()=>out.push('optional')}]);
   executor.execute({...operations(out),resources(){executor.resources.dispatch(true)}});
   executor.submit(false);executor.submit(false);
   assert.deepEqual(out,['capture','present','annotations','optional']);
   assert.equal(executor.admit(2,false),undefined);
   assert.deepEqual(executor.admit(2,true),{allowBackground:false});
   executor.reset(false);assert.equal(deleted,2);
   executor.resources.reconcile([{key:'next',priority:0,run:()=>out.push('next')}]);
   assert.equal(executor.resources.dispatch(true),false);
   executor.resources.reset();assert.equal(deleted,3);
 }finally{
   if(previousRequest===undefined)delete globalThis.requestAnimationFrame;else globalThis.requestAnimationFrame=previousRequest;
   if(previousCancel===undefined)delete globalThis.cancelAnimationFrame;else globalThis.cancelAnimationFrame=previousCancel;
 }
});
