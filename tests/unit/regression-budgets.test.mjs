import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {limit,parsePair,counters,compareCounters,imagePass} from '../browser/regression-budgets.mjs';
import {measureBuild,compareBuilds} from '../browser/build-size.mjs';
const rows={'HDR 장면 캐시':'새 캡처','드로 콜 장면 / HDR':'10 / 3','삼각형 / 점':'2,000 / 7,000','텍스처 / 지오메트리':'30 / 12'};
test('budgets combine relative and absolute allowances without divide by zero',()=>{
  assert.equal(limit(0,{fraction:.2,allowance:4}),4);
  assert.equal(limit(10,{fraction:.2,allowance:4}),14);
  assert.equal(limit(100,{fraction:.2,allowance:4}),120);
  assert.throws(()=>limit(NaN,{fraction:.2,allowance:4}));
  assert.throws(()=>limit(-1,{fraction:.2,allowance:4}));
  assert.deepEqual(parsePair('2,000 / 7,000'),[2000,7000]);
  assert.equal(parsePair('— / 2'),null);
  assert.throws(()=>counters({}));
});
test('fresh scene counters report warnings; cached submissions cannot masquerade as comparisons',()=>{
  assert.ok(compareCounters(rows,rows,true).every(v=>!v.warning&&v.comparable));
  const worse={...rows,'드로 콜 장면 / HDR':'20 / 3'};
  assert.equal(compareCounters(rows,worse,true).find(v=>v.key==='sceneDraws').warning,true);
  const cached={...rows,'HDR 장면 캐시':'재사용','드로 콜 장면 / HDR':'0 / 3'};
  assert.equal(compareCounters(cached,worse,true).find(v=>v.key==='sceneDraws').comparable,false);
  assert.equal(compareCounters(cached,{...worse,'텍스처 / 지오메트리':'100 / 12'}).find(v=>v.key==='textures').warning,true);
  assert.equal(compareCounters(rows,worse).find(v=>v.key==='sceneDraws').comparable,false);
  assert.equal(imagePass({mae:3,changedFraction:.1}),true);
  assert.equal(imagePass({mae:3.01,changedFraction:.1}),false);
  assert.equal(imagePass({mae:0,changedFraction:.11}),false);
  assert.equal(imagePass({mae:NaN,changedFraction:0}),false);
});
test('build measurement counts every file and uses per-file deterministic gzip estimates',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'surv-build-size-'));
  try{
    await assert.rejects(measureBuild(dir),/Not a production build/);
    await writeFile(join(dir,'index.html'),'<html></html>');
    await writeFile(join(dir,'worker.js'),'x'.repeat(10000));
    await writeFile(join(dir,'data.bin'),Buffer.alloc(1000));
    const a=await measureBuild(dir);
    assert.equal(a.raw,11013);assert.equal(a.files.length,3);
    assert.equal(a.javascriptGzip,a.files.find(f=>f.name==='worker.js').gzip);
    assert.deepEqual(await measureBuild(dir),a);
    assert.ok(compareBuilds(a,a).every(v=>v.delta===0));
    const growth=compareBuilds(a,{...a,gzip:a.gzip+65537}).find(v=>v.key==='gzip');
    assert.equal(growth.delta,65537);
    assert.equal('passed' in growth,false);
    assert.equal('maximum' in growth,false);
  }finally{await rm(dir,{recursive:true,force:true});}
});
