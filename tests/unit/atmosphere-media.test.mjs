import assert from 'node:assert/strict';
import {test} from 'node:test';
import {atmosphereLayerCapacity,padAtmosphereLayers,atmosphereMediaDefines,planetPassDefines,surfaceAtlasShader,atmosphereCompositeShader,atmosphereAtlasBakeShader,surfaceShader,atmosphereShader} from '../../src/planet-shaders.ts';
import {planetAppearance,planets} from '../../src/planets.ts';
import {orderedAtmosphereLayers} from '../../src/atmosphere-layers.ts';

const cloud={kind:'cloud',altitude:.01,color:[1,1,1],coverage:.5,opacity:.7};
const aurora={kind:'aurora',altitude:.02,color:[0,1,0],latitude:69,intensity:1e-5};
const hydrogen={...aurora,spectrum:'hydrogen'};
test('atmosphere media variants describe actual layer types, including arbitrary mixtures',()=>{
  for(const [layers,expected] of [
    [[],[0,0,0]],[[cloud],[1,0,0]],[[aurora],[0,1,0]],
    [[hydrogen],[0,1,1]],[[cloud,aurora],[1,1,0]],
    [[hydrogen,cloud],[1,1,1]],[[aurora,hydrogen],[0,1,2]],
    [[cloud,aurora,hydrogen],[1,1,2]]
  ]){
    const actual=atmosphereMediaDefines(layers);
    assert.deepEqual(Object.values(actual),expected);
    assert.deepEqual(atmosphereMediaDefines([...layers].reverse()),actual);
  }
  for(const p of planets){
    const appearance=planetAppearance(p);
    assert.deepEqual(atmosphereMediaDefines(appearance.atmosphere?.layers??[]),
      atmosphereMediaDefines(orderedAtmosphereLayers(appearance.atmosphere)));
  }
});

const f=Math.fround,add=(a,b)=>f(f(a)+f(b)),mul=(a,b)=>f(f(a)*f(b));
const dot=(a,b)=>add(mul(a[0],b[0]),mul(a[1],b[1]));
const evaluate=(a,b,t)=>[add(a[0],mul(b[0],t)),add(a[1],mul(b[1],t))];
// Emulate the original float32 closest-point support test, without
// changing the Gaussian approximation or the integration intervals.
function originalReject(a,b,lo,hi){
  const k=dot(b,b);
  const center=k>1e-6?f(-dot(a,b)/k):mul(.5,add(lo,hi));
  const p=evaluate(a,b,Math.min(hi,Math.max(lo,center)));
  return dot(p,p)>16;
}
function boundsReject(a,b,lo,hi){
  const p=evaluate(a,b,lo),q=evaluate(a,b,hi);
  return [0,1].some(i=>{
    const guard=mul(1e-5,add(add(1,Math.abs(a[i])),mul(.5,Math.abs(b[i]))));
    return Math.min(p[i],q[i])>add(4,guard)||Math.max(p[i],q[i])<add(-4,-guard);
  });
}
test('conservative auroral interval bounds never reject original nonzero support',()=>{
  let state=92814;const random=()=>{state=(Math.imul(1664525,state)+1013904223)>>>0;return state/4294967296;};
  let rejected=0,oldRejected=0,sharpRejected=0;
  for(let i=0;i<200000;i++){
    const scale=10**(random()*4-1);
    const a=[f((random()-.5)*scale),f((random()-.5)*scale)];
    const b=[f((random()-.5)*scale),f((random()-.5)*scale)];
    const lo=f(random()-.5),hi=f(lo+random()*(.5-lo));
    const old=originalReject(a,b,lo,hi);
    if(old)oldRejected++;
    if(boundsReject(a,b,lo,hi)){rejected++;assert.ok(old,'false interval rejection');}
    const width=f(.2+random()*.83);
    const offset=a[0],step=b[0];
    const threshold=add(add(mul(4.00001,width),mul(.5,Math.abs(step))),mul(1e-5,add(add(1,Math.abs(offset)),mul(.5,Math.abs(step)))));
    if(Math.abs(offset)>threshold){
      sharpRejected++;
      assert.ok(originalReject([f(offset/width),a[1]],[f(step/width),b[1]],-.5,.5),'false curtain rejection');
    }
  }
  assert.ok(rejected>30000&&oldRejected>=rejected&&sharpRejected>30000);
  console.log(JSON.stringify({intervals:200000,oldRejected,rejected,sharpRejected,falseRejections:0}));
});

test('planet program keys only specialize the media used by each pass',()=>{
  const empty=planetPassDefines([],false,true);
  const glowing=planetPassDefines([aurora,hydrogen],false,true,true);
  assert.deepEqual(empty.surface,glowing.surface);
  assert.deepEqual(empty.composite,glowing.composite);
  assert.notDeepEqual(empty.bake,glowing.bake);
  const cloudy=planetPassDefines([cloud,aurora],false,true);
  const hydrogenCloud=planetPassDefines([cloud,hydrogen],false,true);
  assert.deepEqual(cloudy.surface,hydrogenCloud.surface);
  assert.deepEqual(cloudy.composite,hydrogenCloud.composite);
  assert.notDeepEqual(cloudy.bake,hydrogenCloud.bake);
  assert.notDeepEqual(empty.surface,cloudy.surface);
  assert.notDeepEqual(empty.surface,planetPassDefines([],false,false).surface);
  assert.notDeepEqual(empty.composite,planetPassDefines([],true,true).composite);
  assert.equal('ATMOSPHERE_BOUNDARIES' in cloudy.bake,false);
});

test('atlas display shaders omit the expensive ray transport source',()=>{
  for(const source of [surfaceAtlasShader,atmosphereCompositeShader]){
    assert.ok(!source.includes('AtmosphereSample traceAtmosphere('));
    assert.ok(!source.includes('void dynamicShell('));
    assert.ok(!source.includes('uniform highp sampler2D viewColumnMap'));
  }
  for(const source of [atmosphereAtlasBakeShader,surfaceShader,atmosphereShader]){
    assert.ok(source.includes('AtmosphereSample traceAtmosphere('));
  }
  assert.ok(surfaceAtlasShader.includes('float cloudColumn('));
  assert.ok(!atmosphereCompositeShader.includes('float cloudColumn('));
});

test('atlas transport loops use actual bounded sample and shell counts',()=>{
  assert.match(atmosphereAtlasBakeShader,/int sampleCount=min\(samples,12\);\s*for\(int j=0;j<sampleCount;j\+\+\)/);
  assert.match(atmosphereAtlasBakeShader,/int eventCount=min\(count,\d+\)\*2;\s*for\(int event=0;event<eventCount;event\+\+\)/);
  assert.doesNotMatch(atmosphereAtlasBakeShader,/if\(j>=samples\)break|if\(event>=2\*count\)break/);
});

test('layer capacity groups nearby counts without changing ordered physical layers',()=>{
  for(const [count,expected] of [[0,0],[1,4],[2,4],[3,4],[4,4],[5,8],[8,8],[9,16],[16,16],[17,32],[33,64]]){
    assert.equal(atmosphereLayerCapacity(count),expected);
    const input=Array.from({length:count},(_,i)=>({id:i}));
    const padded=padAtmosphereLayers(input,()=>({id:-1}));
    assert.equal(padded.length,expected);
    assert.deepEqual(padded.slice(0,count),input);
    for(let i=0;i<count;i++)assert.equal(padded[i],input[i]);
    assert.ok(padded.slice(count).every(v=>v.id===-1));
    assert.equal(new Set(padded.slice(count)).size,expected-count);
  }
  assert.throws(()=>atmosphereLayerCapacity(-1),RangeError);
  assert.throws(()=>atmosphereLayerCapacity(1.5),RangeError);
});

test('production shaders share layer-count variants and loop over the real count',()=>{
  const one=planetPassDefines([cloud],false,true);
  const four=planetPassDefines([cloud,cloud,cloud,cloud],false,true);
  assert.deepEqual(one.surface,four.surface);
  assert.deepEqual(one.bake,four.bake);
  assert.equal(one.surface.ATMOSPHERE_RUNTIME_LAYERS,1);
  assert.notDeepEqual(one.surface,planetPassDefines(Array(5).fill(cloud),false,true).surface);
  for(const source of [surfaceAtlasShader,atmosphereAtlasBakeShader]){
    assert.match(source,/uniform int atmosphereLayerCount;/);
    assert.match(source,/layer\s*<\s*atmosphereLayerCount/);
    assert.doesNotMatch(source,/layer\s*<\s*ATMOSPHERE_LAYERS/);
  }
});
