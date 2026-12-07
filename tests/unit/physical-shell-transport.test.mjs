import assert from 'node:assert/strict';
import {test} from 'node:test';
import {shellKnots,shellImpact,shellCoordinate,shellChord,opticalWeight,emptyTransport,appendTransport,mixedSegment,integrateShell,bakeShellAtlas,traceShellAtlas} from '../shaders/physical-shell-transport.mjs';

const profile={"outerRadius":1.05,"scaleHeights":[0.009,0.004,0.012],"molecular":[0.06,0.12,0.23],"aerosolExtinction":[0.04,0.05,0.07],"aerosolScattering":[0.03,0.04,0.05],"absorption":[0.01,0.02,0.04],"gasGiant":false,"angularRadius":0.004,"asymmetry":[0.48,0.53,0.56]};
const solar=(r,mu)=>[.03,.07,.15].map(t=>Math.exp(-t/Math.max(.08,mu+.12)));
const knots=[1,1.008,1.014,1.025,1.05];
const maxDiff=(a,b)=>Math.max(...a.radiance.map((v,c)=>Math.abs(v-b.radiance[c])),...a.transmission.map((v,c)=>Math.abs(v-b.transmission[c])));

test('shell coordinates round-trip and preserve tangent and layer boundaries',()=>{
 const cuts=shellKnots(profile,[1.008,1.014]);
 assert.ok(cuts.includes(1.008)&&cuts.includes(1.014));
 for(let k=0;k<cuts.length-1;k++)for(const branch of [0,1])for(let i=0;i<=100;i++){
  const u=i/100,b=shellImpact(cuts[k],cuts[k+1],branch,u);
  assert.ok(Math.abs(shellCoordinate(cuts[k],cuts[k+1],branch,b)-u)<1e-6);
  const near=shellChord(cuts[k],cuts[k+1],b,0),far=shellChord(cuts[k],cuts[k+1],b,1);
  assert.equal(near[0],-far[1]);assert.equal(near[1],-far[0]);
 }
});
test('mixed homogeneous media agree with analytic transport, including opaque and vacuum limits',()=>{
 for(const tau of [0,1e-8,.1,1,50,1000])for(const cloud of [0,.4,12]){
  const q=mixedSegment([1,2,3].map(v=>v*opticalWeight(tau)),[tau,tau,tau],[.3,.2,.1],[cloud,cloud,cloud]);
  assert.ok(q.radiance.every((x,c)=>Math.abs(x-([1,2,3][c]+[.3,.2,.1][c])*opticalWeight(tau+cloud))<1e-10));
  assert.ok(q.transmission.every(x=>Math.abs(x-Math.exp(-(tau+cloud)))<1e-12));
 }
 const foreground=mixedSegment([0,0,0],[0,0,0],[0,0,0],[2,2,2]);
 const emission=mixedSegment([0,0,0],[0,0,0],[1,1,1]);
 assert.ok(appendTransport(foreground,emission).radiance.every(x=>Math.abs(x-Math.exp(-2))<1e-12));
 assert.deepEqual(appendTransport(emission,foreground).radiance,[1,1,1]);
});
test('shell atlas approximates mixed cloud extinction and emission in physical ray order',()=>{
 const atlas=bakeShellAtlas(profile,knots,solar,{impact:16,slope:17,azimuth:17,steps:48});
 function reference(b,star,cloud=false){
 let out=emptyTransport();
 function visit(i,side){if(b>=knots[i+1])return;const [front,back]=shellChord(knots[i],knots[i+1],b,side);const q=integrateShell(profile,b,star.s,star.a,front,back,256,solar,(r,z,ds)=>({tau:[0,1,2].map(()=>cloud&&i===1?12*ds:0),source:[0,1,2].map(c=>cloud&&i===1?.15*(c+1)*ds:0),deckColor:[0,0,0]}));out=appendTransport(out,q.total);}
 for(let i=knots.length-2;i>=0;i--)visit(i,0);if(b>=knots[0])for(let i=0;i<knots.length-1;i++)visit(i,1);
 return out;
}
 for(const [b,s,a] of [[0.3,0.7,0.3],[0.85,0.8,-0.1],[0.99,0.6,0.5],[1.004,0.5,0.6],[1.016,-0.3,0.7],[1.032,0.3,-0.4]]){
  const star={s,a,rgb:[1,1,1]};
  const material=(i,side,front,back)=>({tau:[0,1,2].map(()=>i===1?12*(front-back):0),source:[0,1,2].map(c=>i===1?.15*(c+1)*(front-back):0),deckColor:[0,0,0]});
  assert.ok(maxDiff(traceShellAtlas(atlas,b,[star]),reference(b,star))<.06);
  assert.ok(maxDiff(traceShellAtlas(atlas,b,[star],material),reference(b,star,true))<.06);
 }
 assert.deepEqual(traceShellAtlas(atlas,profile.outerRadius,[]),emptyTransport());
});
