import test from 'node:test';
import assert from 'node:assert/strict';
import {createPostprocessGraph} from '../../src/engine/rendering/graph/postprocess-graph.ts';
const ops=out=>Object.fromEntries(['meter','extract','horizontal','vertical','composite'].map(key=>[key,()=>out.push(key)]));
test('production postprocess graph preserves meter, separable glare and display ordering',()=>{
 const g=createPostprocessGraph(),out=[],o=ops(out);
 g.execute('rebuild',o,false);
 assert.deepEqual(out,['meter','extract','horizontal','vertical','composite']);
 out.length=0;g.execute('reuse',o,true);assert.deepEqual(out,['meter','composite']);
 out.length=0;g.execute('disabled',o,true);assert.deepEqual(out,['meter','composite']);
 assert.throws(()=>g.execute('reuse',o,true),/Unavailable graph import: glow/);
});
test('reset and failed writes cannot reuse abandoned glare',()=>{
 const g=createPostprocessGraph(),out=[],o=ops(out);
 g.execute('rebuild',o,false);g.reset();
 assert.throws(()=>g.execute('reuse',o,true),/Unavailable/);
 g.execute('rebuild',o,false);
 assert.throws(()=>g.execute('rebuild',{...o,vertical(){throw Error('driver')}},true),/driver/);
 assert.throws(()=>g.execute('reuse',o,true),/Unavailable/);
});
