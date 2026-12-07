// Check the exact-zero culling against the original nonuniform grid.
// CPU geometry checks do not replace float32 GPU image/timing tests.
import assert from 'node:assert/strict';
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const mix=(a,b,t)=>a+(b-a)*t;
const smooth=(a,b,x)=>{const t=clamp((x-a)/(b-a),0,1);return t*t*(3-2*t)};
const dot=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0);
function support(o,d,span,radius) {
  const [lo,hi]=span, m=Math.max(...o.map(Math.abs))+Math.max(Math.abs(lo),Math.abs(hi))*Math.max(...d.map(Math.abs));
  const guard=8+.0001*m, outer=radius+guard;
  const p=t=>[o[0]+d[0]*t,o[2]+d[2]*t];
  if(Math.max(dot(p(lo),p(lo)),dot(p(hi),p(hi)))<=outer*outer)return span;
  const a=d[0]**2+d[2]**2;
  if(a<.0001)return span;
  const closest=-(o[0]*d[0]+o[2]*d[2])/a;
  const extent=outer*outer-dot(p(closest),p(closest));
  if(extent<0)return [hi,lo];
  const delta=Math.sqrt(extent/a), g=guard*(1+1/Math.sqrt(a));
  return [Math.max(lo,closest-delta-g),Math.min(hi,closest+delta+g)];
}
function height(o,d,span) {
  if(Math.abs(d[1])<.0001)return span;
  const guard=8+.0001*(Math.abs(o[1])+Math.max(...span.map(Math.abs))*Math.abs(d[1]));
  const h=11350+guard, a=(-h-o[1])/d[1], b=(h-o[1])/d[1], g=guard*(1+1/Math.abs(d[1]));
  return [Math.max(span[0],Math.min(a,b)-g),Math.min(span[1],Math.max(a,b)+g)];
}
function grid(o,d,span,count) {
  const [near,far]=span,slope=Math.abs(d[1]),blend=smooth(.00005,.0002,slope);
  const alt=span.map(t=>Math.asinh((o[1]+d[1]*t)/330));
  const planar=Math.max(.0001,Math.hypot(d[0],d[2])), closest=-(o[0]*d[0]+o[2]*d[2])/(planar*planar);
  const impact=Math.hypot(o[0]+d[0]*closest,o[2]+d[2]*closest);
  const scale=Math.hypot(2400,impact)/planar, cb=.35*(1-smooth(.015,.13,slope))*(1-smooth(4000,18000,impact));
  const center=span.map(t=>Math.asinh((t-closest)/scale));
  return i=>{
    if(i<=0)return near;if(i>=count)return far;
    const f=i/count;let t=mix(near,far,f);
    if(blend>0)t=mix(t,clamp((330*Math.sinh(mix(...alt,f))-o[1])/d[1],near,far),blend);
    if(cb>0)t=mix(t,clamp(closest+scale*Math.sinh(mix(...center,f)),near,far),cb);
    return t;
  };
}
function cells(span,node,count,active){
  if(active[1]<active[0])return [0,0];
  function lower(t){let lo=0,hi=count;for(let k=0;k<7&&hi-lo>1;k++){const mid=(lo+hi)>>1;if(node(mid)<=t)lo=mid;else hi=mid;}return lo;}
  return [active[0]>span[0]?Math.max(0,lower(active[0])-1):0,
    active[1]<span[1]?Math.min(count,lower(active[1])+2):count];
}
function interval(o,d){
  const extent=[76000,14500,76000],p=o.map((v,i)=>v/extent[i]),v=d.map((x,i)=>x/extent[i]);
  const a=dot(v,v),b=dot(p,v),disc=b*b-a*(dot(p,p)-1);
  if(disc<=0)return [0,0];
  const lo=Math.max(0,(-b-Math.sqrt(disc))/a),hi=(-b+Math.sqrt(disc))/a;
  return [lo,Math.max(lo,hi)];
}
let state=27869;
function random(){state=(Math.imul(state,1664525)+1013904223)>>>0;return state/4294967296;}
let rays=0,volumeCells=0,volumeSkipped=0,dustCells=0,dustSkipped=0;
for(let i=0;i<30000;i++){
  const o=[(random()-.5)*240000,(random()-.5)*50000,(random()-.5)*240000];
  let y=2*random()-1;
  if(i%4===0)y=(random()-.5)*.0004;
  if(i%4===1)y=Math.sign(y)*(1-random()*.0001);
  const az=random()*Math.PI*2,d=[Math.sqrt(1-y*y)*Math.cos(az),y,Math.sqrt(1-y*y)*Math.sin(az)];
  const span=interval(o,d);
  if(span[1]<=span[0])continue;
  rays++;
  for(const count of [32,64,96]){
    const node=grid(o,d,span,count), radius=count===32?69000:70000;
    const radial=cells(span,node,count,support(o,d,span,radius));
    const vertical=count===32?cells(span,node,count,height(o,d,span)):[0,count];
    const start=Math.max(radial[0],vertical[0]),end=Math.min(radial[1],vertical[1]);
    for(let j=0;j<count;j++){
      const a=node(j),b=node(j+1),t=(a+b)*.5;
      assert.ok(b>=a-1e-6);
      const p=o.map((x,k)=>x+d[k]*t),r=Math.hypot(p[0],p[2]);
      if(count===32)dustCells++;else volumeCells++;
      if(j>=start&&j<end)continue;
      const warp=850*smooth(31000,66000,r)*p[2]/Math.max(1,r);
      const noDust=Math.abs(p[1]-warp)-.5*Math.abs(d[1])*(b-a)>10500;
      assert.ok(r>=radius||(count===32&&noDust),'a contributing cell was skipped');
      if(count===32)dustSkipped++;else volumeSkipped++;
    }
  }
}
assert.ok(rays>1000&&volumeSkipped>0&&dustSkipped>0);
console.log(JSON.stringify({rays,volumeCells,volumeSkipped,dustCells,dustSkipped},null,2));
