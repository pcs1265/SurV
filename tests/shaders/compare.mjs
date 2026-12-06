import {readFile,writeFile} from 'node:fs/promises';
import {calibration,compareTiming,metric} from './timing.mjs';
const [basePath,headPath,out]=process.argv.slice(2);
const base=JSON.parse(await readFile(basePath,'utf8')),head=JSON.parse(await readFile(headPath,'utf8'));
if(base.status!=='pass'||head.status!=='pass'||base.version!==head.version||base.renderer!==head.renderer||base.width!==head.width||base.height!==head.height||!!base.histogramUnsupported!==!!head.histogramUnsupported)throw Error('Incompatible benchmark reports');
const cases=new Map(base.cases.map(c=>[c.name,c]));
if(cases.size!==base.cases.length||head.cases.length!==cases.size)throw Error('Benchmark cases changed');
const all=[...base.cases,...head.cases];
const valid=key=>metric(all,key)&&calibration(base.cases,key)&&calibration(head.cases,key);
const key=valid('gpuMs')?'gpuMs':valid('wallMs')?'wallMs':null;
if(!key)throw Error('Neither GPU query nor completed-work wall timing detected the positive control');
const results=[];
for(const h of head.cases){
  const b=cases.get(h.name);
  if(!b||h.repetitions!==b.repetitions||JSON.stringify(h.details)!==JSON.stringify(b.details))throw Error('Workload mismatch: '+h.name);
  cases.delete(h.name);
  if(h.name.startsWith('control-'))continue;
  const timing=compareTiming(b,h,key);
  let image;
  if(h.name.startsWith('planet-')){
    const a=Buffer.from(b.pixels??'','base64'),c=Buffer.from(h.pixels??'','base64');
    const width=h.details.frameWidth??base.width,height=h.details.frameHeight??base.height;
    if(a.length!==width*height*4||c.length!==a.length)throw Error('Missing fixed planet capture '+h.name);
    let sum=0,max=0,changed=0,alpha=0;
    for(let i=0;i<a.length;i+=4){
      let largest=0;
      for(let j=0;j<3;j++){
        const delta=Math.abs(a[i+j]-c[i+j]);
        sum+=delta;max=Math.max(max,delta);largest=Math.max(largest,delta);
      }
      if(largest>8)changed++;
      alpha=Math.max(alpha,Math.abs(a[i+3]-c[i+3]));
    }
    image={mae:sum/(a.length*.75),max,changedFraction:changed/(a.length/4),alphaMax:alpha};
    // At this low resolution and fixed lighting, a larger discrepancy
    // warrants investigation rather than automatic baseline acceptance.
    image.passed=image.mae<=.5&&image.changedFraction<=.01&&alpha<=1;
  }
  const closeUpTarget=h.name.includes('-close-')?{requiredRatio:.25,met:timing.ratio<=.25}:undefined;
  results.push({name:h.name,...timing,passed:timing.passed&&(image?.passed??true),image,closeUpTarget,baseCalls:b.samples.map(s=>s.calls),headCalls:h.samples.map(s=>s.calls)});
}
if(cases.size||!results.length)throw Error('Missing workloads');
const report={metric:key,renderer:head.renderer,histogramUnsupported:!!head.histogramUnsupported,results};
await writeFile(out,JSON.stringify(report,null,2));
console.log('### Shader execution regression');
console.log('Metric: '+(key==='gpuMs'?'GPU elapsed timer query':'completed-work wall time (includes submission and synchronization)')+'; renderer: '+head.renderer);
console.log('Positive control: passed on both builds. Nine samples per workload.');
console.log('| Workload | Base median ms | Candidate median ms | Change | Base P95 | Candidate P95 | Result |');
console.log('|---|---:|---:|---:|---:|---:|---|');
for(const r of results)console.log('| '+[r.name,r.base.median.toFixed(3),r.head.median.toFixed(3),((r.ratio-1)*100).toFixed(1)+'%',r.base.p95.toFixed(3),r.head.p95.toFixed(3),r.passed?'Within reference':'Changed'].join(' | ')+' |');
console.log('\n| Fixed planet image | RGB MAE | Max RGB | Pixels Δ > 8 | Alpha max | Result |');
console.log('|---|---:|---:|---:|---:|---|');
for(const r of results.filter(r=>r.image)){
  const i=r.image;
  console.log('| '+[r.name,i.mae.toFixed(5),i.max,(100*i.changedFraction).toFixed(3)+'%',i.alphaMax,i.passed?'Similar':'Changed'].join(' | ')+' |');
}
const targets=results.filter(r=>r.closeUpTarget);
if(targets.length){
  console.log('\n### Close-up performance target (75% reduction)');
  for(const r of targets)console.log(r.name+': '+(100*(1-r.ratio)).toFixed(1)+'% reduction — '+(r.closeUpTarget.met?'MET':'NOT MET'));
  console.log('A timing ratio of 0.25 or less is an aspirational target, not a merge gate; physical GPU validation remains separate.');
}
if(head.histogramUnsupported)console.log('GPU histogram unsupported on this runner; not measured.');
console.log('Reporting threshold: candidate Q25 > base Q75 + max(35%, '+(key==='gpuMs'?'0.15':'0.35')+' ms). Timings on SwiftShader are not physical GPU speed guarantees.');
// Image and timing differences are observations, not correctness failures.
if(results.some(r=>!r.passed))console.log('Differences exceeded reporting thresholds; review the measurements and images.');
