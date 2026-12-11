// Compare spatial indexing with the exhaustive collision checks.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
const source = readFileSync(new URL('../src/marker-layout.ts', import.meta.url), 'utf8');
const { placeMarkerLabels } = new Function(stripTypeScriptTypes(source).replace(/^export /gm, '') +
  '\nreturn { placeMarkerLabels };')();
const overlaps=(a,b)=>a.left<b.right+3&&a.right+3>b.left&&a.top<b.bottom+3&&a.bottom+3>b.top;
function exhaustive(candidates,width,height){
  const placed=new Map(),ordered=[...candidates].sort((a,b)=>b.priority-a.priority||a.id.localeCompare(b.id));
  for(const candidate of ordered){
    const {x,y,width:w,height:h}=candidate;
    if(w<=0||h<=0||w+12>width||h+12>height)continue;
    const sides=candidate.preferLeft?[-1,1]:[1,-1], offsets=[-h/2-16,-h/2-8,h/2+8,0];
    let found=false;
    for(const dy of offsets){
      for(const side of sides){
        const left=Math.max(6,Math.min(width-w-6,x+(side<0?-w-24:24)));
        const top=Math.max(6,Math.min(height-h-6,y+dy-h/2));
        const box={left,top,right:left+w,bottom:top+h};
        if(side<0?box.right>x-8:box.left<x+8)continue;
        if([...placed.values()].some(other=>overlaps(box,other)))continue;
        if(ordered.some(other=>other.id!==candidate.id&&other.priority>=candidate.priority&&
          overlaps(box,{left:other.x-4,top:other.y-4,right:other.x+4,bottom:other.y+4})))continue;
        placed.set(candidate.id,box);found=true;break;
      }
      if(found)break;
    }
  }
  return placed;
}
let state=4379;
const random=()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state/4294967296};
let cases=0,candidates=0;
for(const count of [0,3,23,24,64,128,256]){
  for(let i=0;i<80;i++){
    const width=120+random()*1800,height=120+random()*1100;
    const list=Array.from({length:count},(_,j)=>({
      id:'label-'+j,x:(random()*1.1-.05)*width,y:(random()*1.1-.05)*height,
      width:4+random()*200,height:10+random()*40,priority:Math.floor(random()*4),preferLeft:random()>.5
    }));
    const result=placeMarkerLabels(list,width,height);
    assert.deepEqual([...result],[...exhaustive(list,width,height)]);
    for(const {id,x} of list){
      const rect=result.get(id);
      if(rect)assert.ok(rect.right<=x-8||rect.left>=x+8,'callout leaves room for its marker');
    }
    cases++;candidates+=count;
  }
}
console.log(JSON.stringify({cases,candidates},null,2));
