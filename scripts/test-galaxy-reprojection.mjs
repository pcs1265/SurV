// Verify perspective direction reprojection and guarded interpolation on
// synthetic fields. Real galaxy image quality and GPU cost require WebGL tests.
import assert from 'node:assert/strict';
const dot=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0);
const norm=a=>{const l=Math.hypot(...a);return a.map(x=>x/l)};
const sub=(a,b)=>a.map((v,i)=>v-b[i]);
const mix=(a,b,t)=>a+(b-a)*t;
function view(yaw,pitch,width,height,offset){
  const forward=[Math.sin(yaw)*Math.cos(pitch),Math.sin(pitch),-Math.cos(yaw)*Math.cos(pitch)];
  const right=[Math.cos(yaw),0,Math.sin(yaw)];
  const up=[-Math.sin(yaw)*Math.sin(pitch),Math.cos(pitch),Math.cos(yaw)*Math.sin(pitch)];
  const sy=1/Math.tan(24*Math.PI/180),sx=sy*height/width;
  function ray(screen){
    const x=(screen[0]-offset[0])/sx,y=(screen[1]-offset[1])/sy;
    return norm(forward.map((v,i)=>v+right[i]*x+up[i]*y));
  }
  function project(d){
    const z=dot(d,forward);
    if(z<=0)return;
    return [sx*dot(d,right)/z+offset[0],sy*dot(d,up)/z+offset[1]];
  }
  function angle(s){
    const d=ray(s);
    return Math.max(Math.hypot(...sub(ray([s[0]+2/width,s[1]]),d)),
      Math.hypot(...sub(ray([s[0],s[1]+2/height]),d)));
  }
  return {ray,project,angle,width,height};
}
let accepted=0,rejected=0,edgeRejected=0,contrastRejected=0,angleRejected=0;
let maxDirectionError=0,maxSmoothError=0;
for(const [w,h] of [[160,90],[80,120],[128,128]])for(const offset of [[0,0],[.15,-.25]]){
  const before=view(.3,.25,w,h,offset);
  for(const delta of [-.06,-.02,.01,.07]){
    const after=view(.3+delta,.25+delta*.2,w,h,offset);
    const field=d=>.6+.25*d[0]+.1*d[1]+.05*d[2];
    const sharp=d=>d[0]>.3?1:.01;
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
      const screen=[2*(x+.5)/w-1,2*(y+.5)/h-1],ray=after.ray(screen);
      const previous=before.project(ray);
      if(!previous){rejected++;continue;}
      const error=Math.hypot(...sub(before.ray(previous),ray));
      maxDirectionError=Math.max(maxDirectionError,error);
      assert.ok(error<1e-12);
      const uv=previous.map(v=>.5+.5*v);
      if(uv[0]<1.5/w||uv[0]>1-1.5/w||uv[1]<1.5/h||uv[1]>1-1.5/h){
        rejected++;edgeRejected++;continue;
      }
      const a=after.angle(screen),b=before.angle(previous);
      if(Math.abs(a-b)>.06*Math.max(a,b)){rejected++;angleRejected++;continue;}
      const px=uv[0]*w-.5,py=uv[1]*h-.5,i=Math.floor(px),j=Math.floor(py);
      assert.ok(i>=0&&j>=0&&i+1<w&&j+1<h);
      const samples=[[i,j],[i+1,j],[i,j+1],[i+1,j+1]].map(([a,b])=>before.ray([2*(a+.5)/w-1,2*(b+.5)/h-1]));
      const step=samples.map(sharp);
      if(Math.max(...step)-Math.min(...step)>.12*Math.max(...step)+1e-12)contrastRejected++;
      const light=samples.map(field),peak=Math.max(...light);
      if(peak-Math.min(...light)>.12*peak+1e-12){rejected++;continue;}
      const value=mix(mix(light[0],light[1],px-i),mix(light[2],light[3],px-i),py-j);
      maxSmoothError=Math.max(maxSmoothError,Math.abs(value/field(ray)-1));
      accepted++;
    }
  }
}
assert.ok(accepted>0&&edgeRejected>0&&contrastRejected>0);
assert.ok(maxSmoothError<.0001);
console.log(JSON.stringify({accepted,rejected,edgeRejected,angleRejected,contrastRejected,maxDirectionError,maxSmoothError},null,2));
