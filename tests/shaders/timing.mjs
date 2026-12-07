export function summarize(samples){
  if(samples.length<7||samples.some(v=>!Number.isFinite(v)||v<=0))throw Error('Invalid timing sample set');
  const sorted=[...samples].sort((a,b)=>a-b);
  const q=p=>sorted[Math.floor((sorted.length-1)*p)];
  return {median:q(.5),q25:q(.25),q75:q(.75),p95:sorted[Math.ceil(.95*sorted.length)-1],min:sorted[0],max:sorted.at(-1)};
}
export function metric(cases,key){
  return cases.every(c=>c.samples.length===9&&c.samples.every(s=>Number.isFinite(s[key])&&s[key]>0));
}
export function compareTiming(base,head,key){
  const a=summarize(base.samples.map(s=>s[key])),b=summarize(head.samples.map(s=>s[key]));
  // Compare central intervals, not just medians. Absolute floor prevents
  // tiny workloads and clock quantization from triggering a regression.
  const floor=key==='gpuMs'?.15:.35;
  const limit=a.q75+Math.max(a.q75*.35,floor);
  return {base:a,head:b,ratio:b.median/a.median,limit,passed:b.q25<=limit};
}
export function calibration(cases,key){
  const a=cases.find(c=>c.name==='control-8'),b=cases.find(c=>c.name==='control-256');
  if(!a||!b)return false;
  const light=summarize(a.samples.map(s=>s[key])),heavy=summarize(b.samples.map(s=>s[key]));
  return heavy.q25>light.q75*1.5;
}
