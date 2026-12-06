import assert from 'node:assert/strict';
import {test} from 'node:test';

const f=Math.fround;
function depthAt(r,b2,near){
  const d=f(f(r*r)-b2);
  return d<=0?null:f(Math.sqrt(d))*(near?1:-1);
}
function reference(boundaries,b2,front,back){
  const result=[];
  let cursor=front;
  function segment(a,b){
    if(a>b)result.push([a,b]);
  }
  function trace(a,b){
    if(a>0&&b<0){segment(a,0);a=0;}
    segment(a,b);
  }
  for(let event=0;event<boundaries.length*2;event++){
    const near=event<boundaries.length;
    const d=depthAt(boundaries[near?event:boundaries.length*2-1-event],b2,near);
    if(d===null)continue;
    if(d<back)break;
    trace(cursor,d);cursor=d;
  }
  trace(cursor,back);
  return result;
}
function streamed(boundaries,b2,front,back){
  const result=[];
  let cursor=front,event=0,endpoint=back,pendingEndpoint=false;
  for(let interval=0;interval<boundaries.length*2+2;interval++){
    if(!pendingEndpoint){
      endpoint=back;
      while(event<boundaries.length*2){
        const current=event++,near=current<boundaries.length;
        const d=depthAt(boundaries[near?current:boundaries.length*2-1-current],b2,near);
        if(d===null)continue;
        if(d<back){event=boundaries.length*2;break;}
        endpoint=d;break;
      }
    }
    const split=cursor>0&&endpoint<0;
    const next=split?0:endpoint;
    if(cursor>next)result.push([cursor,next]);
    cursor=next;pendingEndpoint=split;
    if(!pendingEndpoint&&endpoint===back)break;
  }
  return result;
}
test('streamed shell events preserve the old positive-length intervals and tangent split',()=>{
  let seed=80421;
  const rnd=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
  let intervals=0;
  for(let i=0;i<60000;i++){
    const outer=f(1+.5*rnd());
    const b2=f(rnd()*outer*outer);
    const front=f(Math.sqrt(Math.max(0,f(f(outer*outer)-b2))));
    const boundaries=Array.from({length:i%17},()=>f(1+(outer-1)*rnd())).sort((a,b)=>b-a);
    if(boundaries.length&&i%5===0)boundaries[0]=outer;
    if(boundaries.length>1&&i%7===0)boundaries[1]=boundaries[0];
    let back=f(front*(2*rnd()-1));
    if(i%4===0)back=-front;
    if(i%11===0)back=0;
    if(i%13===0)back=front;
    if(i%19===0&&boundaries.length)back=depthAt(boundaries.at(-1),b2,false)??back;
    const expected=reference(boundaries,b2,front,back);
    const actual=streamed(boundaries,b2,front,back);
    assert.deepEqual(actual,expected);
    intervals+=actual.length;
  }
  console.log(JSON.stringify({rays:60000,intervals,changedIntervals:0}));
});
