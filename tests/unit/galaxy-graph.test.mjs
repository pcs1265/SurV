import test from 'node:test';
import assert from 'node:assert/strict';
import {createGalaxyGraph} from '../../src/engine/rendering/graph/galaxy-graph.ts';
test('galaxy graph establishes optical and camera state before integrating and composing',()=>{
 const g=createGalaxyGraph(),out=[];
 const ops=Object.fromEntries(['reference','observer','prepareView','integrate','composite'].map(key=>[key,()=>out.push(key)]));
 g.execute(ops);assert.deepEqual(out,['reference','observer','prepareView','integrate','composite']);
 out.length=0;
 assert.throws(()=>g.execute({...ops,integrate(){throw Error('failed')}}),/failed/);
 assert.deepEqual(out,['reference','observer','prepareView']);
 g.reset();out.length=0;g.execute(ops);assert.equal(out.at(-1),'composite');
});
