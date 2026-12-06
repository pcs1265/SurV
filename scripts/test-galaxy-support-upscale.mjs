// Compare ordinary bilinear reconstruction with exact geometric support.
// Synthetic chord radiance is positive inside the ellipsoid/cylinder
// intersection and zero outside. This tests edge leakage, not dust detail.
import assert from 'node:assert/strict';
const dot=(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0);
const norm=a=>{const l=Math.hypot(...a);return a.map(v=>v/l)};
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const extent=[76000,14500,76000],radius=70000;
function interval(o,d){
  const p=o.map((v,i)=>v/extent[i]),v=d.map((x,i)=>x/extent[i]);
  const a=dot(v,v),b=dot(p,v),det=b*b-a*(dot(p,p)-1);
  if(det<=0)return [0,0];
  const near=Math.max(0,(-b-Math.sqrt(det))/a);
  return [near,Math.max(near,Math.min(850000,(-b+Math.sqrt(det))/a))];
}
function misses(o,d,span){
  const a=d[0]**2+d[2]**2;
  const t=a>0?Math.max(span[0],Math.min(span[1],-(o[0]*d[0]+o[2]*d[2])/a)):span[0];
  const guard=2+.00001*Math.max(Math.abs(o[0]),Math.abs(o[2]),Math.max(Math.abs(d[0]),Math.abs(d[2]))*Math.max(...span.map(Math.abs)));
  return (o[0]+d[0]*t)**2+(o[2]+d[2]*t)**2>=(radius+guard)**2;
}
function chord(o,d,span){
  const a=d[0]**2+d[2]**2,b=o[0]*d[0]+o[2]*d[2],c=o[0]**2+o[2]**2-radius**2;
  if(a===0)return c<0?span[1]-span[0]:0;
  const det=b*b-a*c;
  if(det<=0)return 0;
  return Math.max(0,Math.min(span[1],(-b+Math.sqrt(det))/a)-Math.max(span[0],(-b-Math.sqrt(det))/a));
}
function view(o,w,h){
  const forward=norm(o.map(x=>-x)),right=norm(cross(forward,[0,0,1])),up=cross(right,forward);
  const ty=Math.tan(Math.PI*24/180),tx=ty*w/h;
  return (x,y)=>norm(forward.map((v,i)=>v+right[i]*x*tx+up[i]*y*ty));
}
const mix=(a,b,t)=>a+(b-a)*t;
let pixels=0,mixed=0,removed=0,wrong=0,oldSquared=0,newSquared=0,oldOutside=0,newOutside=0;
for(const o of [[0,220000,0],[100000,160000,50000],[150000,20000,20000],[0,-220000,0],[0,1000,0]]){
  for(const [w,h] of [[47,35],[64,48],[95,67]]){
    const ray=view(o,w,h), data=[];
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
      const d=ray(2*(x+.5)/w-1,2*(y+.5)/h-1);
      data.push(chord(o,d,interval(o,d))/48000);
    }
    const get=(x,y)=>data[Math.max(0,Math.min(h-1,y))*w+Math.max(0,Math.min(w-1,x))];
    const fw=w*3,fh=h*3;
    for(let y=0;y<fh;y++)for(let x=0;x<fw;x++){
      const sx=2*(x+.5)/fw-1,sy=2*(y+.5)/fh-1;
      const u=(sx+1)*w/2-.5,v=(sy+1)*h/2-.5,i=Math.floor(u),j=Math.floor(v);
      const a=get(i,j),b=get(i+1,j),c=get(i,j+1),d=get(i+1,j+1);
      const old=mix(mix(a,b,u-i),mix(c,d,u-i),v-j);
      const coverage=mix(mix(+(a>0),+(b>0),u-i),mix(+(c>0),+(d>0),u-i),v-j);
      const direction=ray(sx,sy),span=interval(o,direction),actual=chord(o,direction,span)/48000;
      let improved=old;pixels++;
      if(coverage>0&&coverage<1){
        mixed++;
        if(span[1]<=span[0]||misses(o,direction,span)){
          improved=0;if(old>0)removed++;
          if(actual>1e-10)wrong++;
        }
      }
      if(actual===0){oldOutside+=old;newOutside+=improved;}
      oldSquared+=(actual-old)**2;newSquared+=(actual-improved)**2;
    }
  }
}
assert.equal(wrong,0);
assert.ok(removed>0&&newOutside<oldOutside*.05);
assert.ok(newSquared<oldSquared);
console.log(JSON.stringify({pixels,mixed,removed,wrong,oldOutside,newOutside,oldRms:Math.sqrt(oldSquared/pixels),newRms:Math.sqrt(newSquared/pixels)},null,2));
