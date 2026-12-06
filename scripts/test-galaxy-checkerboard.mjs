// CPU reconstruction checks. Four-neighbour agreement is a heuristic,
// not a proof that a missing sample has no unresolved narrow feature.
import assert from 'node:assert/strict';
let direct=0,reconstructed=0,repaired=0,maximum=0;
for(const [w,h] of [[4,4],[5,7],[127,81],[128,80],[257,193]]){
  const stride=Math.ceil(w/2), packed=new Float64Array(stride*h*3);
  const field=(x,y)=>[.4+.0002*x+.0003*y,.1+.0001*x,.2+.0002*y].map(v=>v*(x>=w/2?3:1));
  const read=(x,y)=>{
    assert.ok(x>=0&&x<w&&y>=0&&y<h&&(x+y)%2===0);
    const index=3*(Math.floor(x/2)+stride*y);
    return Array.from(packed.subarray(index,index+3));
  };
  for(let y=0;y<h;y++)for(let i=0;i<stride;i++){
    const x=2*i+y%2;
    if(x<w)packed.set(field(x,y),3*(i+stride*y));
  }
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const actual=field(x,y);
    if((x+y)%2===0){assert.deepEqual(read(x,y),actual);direct++;continue;}
    if(x===0||x===w-1||y===0||y===h-1){repaired++;continue;}
    const n=[read(x-1,y),read(x+1,y),read(x,y-1),read(x,y+1)];
    const high=actual.map((_,i)=>Math.max(...n.map(a=>a[i])));
    const low=actual.map((_,i)=>Math.min(...n.map(a=>a[i])));
    const allow=high.every((v,i)=>v-low[i]<=v*.04+1e-12);
    if(x===Math.ceil(w/2)-1||x===Math.ceil(w/2))assert.equal(allow,false);
    if(!allow){repaired++;continue;}
    reconstructed++;
    const average=actual.map((_,i)=>n.reduce((sum,v)=>sum+v[i],0)*.25);
    maximum=Math.max(maximum,...average.map((v,i)=>Math.abs(v/actual[i]-1)));
  }
}
assert.ok(reconstructed>0&&repaired>0&&maximum<1e-12);
console.log(JSON.stringify({direct,reconstructed,repaired,maximum},null,2));
