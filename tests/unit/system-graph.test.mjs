import test from 'node:test';
import assert from 'node:assert/strict';
import {createSystemGraph} from '../../src/engine/rendering/graph/system-graph.ts';
test('system graph prepares all bodies, bakes transport, draws background and geometry before updating demand',()=>{
 const graph=createSystemGraph(),out=[];
 const ops=Object.fromEntries(['prepare','transport','background','geometry','resourcePlan'].map(k=>[k,()=>out.push(k)]));
 graph.execute(ops);
 assert.deepEqual(out,['prepare','transport','background','geometry','resourcePlan']);
 out.length=0;
 assert.throws(()=>graph.execute({...ops,transport(){throw Error('transport failed')}}),/transport failed/);
 assert.deepEqual(out,['prepare']);
 graph.reset();out.length=0;graph.execute(ops);assert.equal(out.at(-1),'resourcePlan');
});
