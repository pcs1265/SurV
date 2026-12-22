import test from 'node:test';
import assert from 'node:assert/strict';
import {createTerrainPatchMesh} from '../../src/engine/streaming/terrain-mesh.ts';
import {sweepTerrainPatches} from '../../src/engine/streaming/terrain-sweep.ts';
import {terrainCubeDirection} from '../../src/engine/streaming/terrain-tiles.ts';
import {stepPointMotion} from '../../src/engine/physics/point-motion.ts';
const segments=8,radius=6371000,size=12;
const patch=(id,skirt=false)=>{
 const surface=new Uint16Array(size*size*4);
 for(let i=3;i<surface.length;i+=4)surface[i]=0x3800;
 return {id,segments,mesh:createTerrainPatchMesh({id,size,surface},10,1,radius,segments,skirt)};
};
const scale=(a,s)=>a.map(x=>x*s);
const point=(m,i)=>m.anchorMeters.map((v,k)=>v+m.positions[i*3+k]);
const direction=(face,u,v,r)=>{const d=terrainCubeDirection(face,u,v);return [d[2]*r,-d[1]*r,d[0]*r];};
test('continuous point sweep catches a high-speed crossing at actual triangle depth on every face',()=>{
 for(let face=0;face<6;face++){
  const p=patch({face,level:4,x:8,y:8},true);
  const [a,b,c]=[...p.mesh.indices.slice(0,3)].map(i=>point(p.mesh,i));
  const q=a.map((v,k)=>.2*v+.3*b[k]+.5*c[k]),r=Math.hypot(...q);
  const from=scale(q,(r+100)/r),to=scale(q,(r-900)/r);
  const hit=sweepTerrainPatches([p],from,to);
  assert.equal(hit.status,'hit');assert.ok(Math.abs(hit.fraction-.1)<1e-8);
  assert.ok(Math.hypot(...hit.pointMeters.map((v,i)=>v-q[i]))<1e-5);
  assert.equal(sweepTerrainPatches([p],q,from).status,'clear');
  const initial=sweepTerrainPatches([p],to,from);
  assert.equal(initial.status,'hit');assert.equal(initial.fraction,0);
 }
});
test('angular coverage requires a continuous resident path, not just ready endpoints',()=>{
 const a=patch({face:4,level:4,x:8,y:8}),b=patch({...a.id,x:9}),c=patch({...a.id,x:10});
 const r=radius*1.2,from=direction(4,.0625,.0625,r),middle=direction(4,.1875,.0625,r),end=direction(4,.3125,.0625,r);
 assert.equal(sweepTerrainPatches([a,b],from,middle).status,'clear');
 assert.equal(sweepTerrainPatches([a,c],from,end).status,'unavailable');
 assert.equal(sweepTerrainPatches([a,b,c],from,end).status,'clear');
 assert.equal(sweepTerrainPatches([],from,from).status,'unavailable');
});
test('fixed-step point integrator stops at the swept surface and pauses on missing coverage',()=>{
 const p=patch({face:4,level:4,x:8,y:8});
 const q=point(p.mesh,10),r=Math.hypot(...q),positionMeters=scale(q,(r+100)/r);
 const state={positionMeters,velocityMetersPerSecond:scale(q,-200000/r)};
 const step=stepPointMotion(state,[0,0,0],1/120,(a,b)=>sweepTerrainPatches([p],a,b));
 assert.equal(step.contact.status,'hit');assert.equal(step.advanced,true);
 assert.ok(Math.hypot(...step.state.positionMeters.map((v,i)=>v-q[i]))<.1);
 assert.equal(stepPointMotion(state,[0,0,0],1/120,(a,b)=>sweepTerrainPatches([],a,b)).advanced,false);
});
