import assert from 'node:assert/strict';
import {test} from 'node:test';
import {summarize,metric,calibration,compareTiming} from '../shaders/timing.mjs';
const workload=(name,values)=>({name,samples:values.map(wallMs=>({wallMs,gpuMs:null}))});
const constant=(name,value)=>workload(name,Array(9).fill(value));
test('timing statistics and missing queries',()=>{
  assert.deepEqual(summarize([9,3,4,1,2,6,7,8,5]),{median:5,q25:3,q75:7,p95:9,min:1,max:9});
  assert.throws(()=>summarize([1,2]));
  assert.throws(()=>summarize(Array(9).fill(0)));
  assert.equal(metric([constant('a',2)],'gpuMs'),false);
  assert.equal(metric([constant('a',2)],'wallMs'),true);
});
test('calibration detects added shader work and gates robust regressions',()=>{
  assert.ok(calibration([constant('control-8',1),constant('control-256',3)],'wallMs'));
  assert.equal(calibration([constant('control-8',1),constant('control-256',1)],'wallMs'),false);
  const a=constant('a',2);
  assert.ok(compareTiming(a,constant('a',2.1),'wallMs').passed);
  assert.equal(compareTiming(a,constant('a',3),'wallMs').passed,false);
  assert.ok(compareTiming(a,workload('a',[2,2,2,2,2,2,2,20,20]),'wallMs').passed);
  assert.ok(compareTiming(constant('a',.01),constant('a',.2),'wallMs').passed);
});
