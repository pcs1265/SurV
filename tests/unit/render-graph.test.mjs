import test from 'node:test';
import assert from 'node:assert/strict';
import {compileRenderGraph} from '../../src/engine/rendering/graph/render-graph.ts';
import {ResourceVersions} from '../../src/engine/rendering/resources/resource-versions.ts';
const pass=(id,reads,writes,extra={})=>({id,reads,writes,execute:out=>out.push(id),...extra});
test('graph orders producers, prunes dead passes, preserves side effects and computes lifetimes',()=>{
 const graph=compileRenderGraph([pass('display',['lit'],['screen']),pass('unused',['scene'],['unused']),
 pass('light',['scene'],['lit']),pass('meter',['lit'],[],{sideEffect:true})],['scene'],['screen']);
 assert.deepEqual(graph.order,['light','display','meter']);
 assert.deepEqual(graph.lifetimes.get('lit'),{first:0,last:2});
 assert.deepEqual(graph.lifetimes.get('screen'),{first:1,last:3});
 const v=new ResourceVersions(),out=[];v.publish('scene');graph.execute(out,v);
 assert.deepEqual(out,graph.order);
});
test('explicit persistent cache survives equal inputs, not input changes or output invalidation',()=>{
 const v=new ResourceVersions(),out=[];
 const graph=compileRenderGraph([pass('bake',['profile'],['lut'],{cache:'inputs'}),pass('draw',['lut'],['screen'])],['profile'],['screen']);
 v.publish('profile');graph.execute(out,v);graph.execute(out,v);
 assert.deepEqual(out,['bake','draw','draw']);
 v.invalidate('lut');graph.execute(out,v);v.publish('profile');graph.execute(out,v);
 assert.deepEqual(out.slice(3),['bake','draw','bake','draw']);
 v.clear();assert.throws(()=>graph.execute(out,v),/Unavailable/);
});
test('invalid dependencies and ambiguous logical writes are rejected',()=>{
 assert.throws(()=>compileRenderGraph([pass('a',['x'],['y'])],[],['y']),/Missing input/);
 assert.throws(()=>compileRenderGraph([pass('a',['y'],['x']),pass('b',['x'],['y'])],[],['x']),/Cyclic/);
 assert.throws(()=>compileRenderGraph([pass('a',[],['x']),pass('b',[],['x'])],[],['x']),/Multiple producers/);
 assert.throws(()=>compileRenderGraph([pass('a',['x'],['x'])],[],['x']),/feedback/);
});
test('failed writes invalidate old content and can be retried',()=>{
 const v=new ResourceVersions();let fail=false;
 const graph=compileRenderGraph([pass('a',['input'],['output'],{cache:'inputs',execute(){if(fail)throw Error('failed')}})],['input'],['output']);
 v.publish('input');graph.execute([],v);fail=true;v.publish('input');
 assert.throws(()=>graph.execute([],v),/failed/);assert.equal(v.version('output'),undefined);
 fail=false;graph.execute([],v);assert.ok(v.version('output'));
});
