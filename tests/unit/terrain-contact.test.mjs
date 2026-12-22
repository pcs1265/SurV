import test from 'node:test';
import assert from 'node:assert/strict';
import {createTerrainPatchMesh} from '../../src/engine/streaming/terrain-mesh.ts';
import {terrainPatchContact} from '../../src/engine/streaming/terrain-contact.ts';
import {terrainCubeDirection} from '../../src/engine/streaming/terrain-tiles.ts';
import {terrainRelief} from '../../src/terrain.ts';
const size=12,core=10,gutter=1,segments=8,radius=6371000;
function make(id){
 const surface=new Uint16Array(size*size*4);
 for(let i=3;i<surface.length;i+=4)surface[i]=0x3800;
 return createTerrainPatchMesh({id,size,surface},core,gutter,radius,segments);
}
const point=(mesh,i)=>mesh.anchorMeters.map((v,k)=>v+mesh.positions[3*i+k]);
test('radial contact intersects the rendered triangle rather than an analytic sphere on all faces',()=>{
 for(let face=0;face<6;face++){
   const id={face,level:4,x:8,y:8},mesh=make(id),indices=[...mesh.indices.slice(0,3)];
   const a=point(mesh,indices[0]),b=point(mesh,indices[1]),c=point(mesh,indices[2]);
   const q=a.map((v,k)=>.2*v+.3*b[k]+.5*c[k]),r=Math.hypot(...q);
   const observer=q.map(v=>v*(r+12)/r);
   const hit=terrainPatchContact(id,mesh,segments,observer);
   assert.ok(hit);assert.ok(Math.abs(hit.radialAltitudeMeters-12)<1e-5);
   assert.ok(Math.hypot(...hit.pointMeters.map((v,k)=>v-q[k]))<1e-5);
   assert.ok(hit.normal.reduce((sum,n,k)=>sum+n*q[k],0)>0);
   assert.ok(hit.radiusMeters<radius*(1+.5*terrainRelief.heightScale));
   const below=terrainPatchContact(id,mesh,segments,q.map(v=>v*(r-3)/r));
   assert.ok(Math.abs(below.radialAltitudeMeters+3)<1e-5);
   assert.equal(terrainPatchContact(id,mesh,segments,q.map(v=>-v)),undefined);
 }
});
test('shared edge and unprepared regions do not return fabricated contacts',()=>{
 const a={face:4,level:4,x:8,y:8},b={...a,x:9},am=make(a),bm=make(b);
 const edge=point(am,segments);
 const ah=terrainPatchContact(a,am,segments,edge),bh=terrainPatchContact(b,bm,segments,edge);
 assert.ok(ah);assert.ok(bh);assert.ok(Math.abs(ah.radiusMeters-bh.radiusMeters)<.1);
 const d=terrainCubeDirection(4,-.9,-.9),far=[d[2]*radius,-d[1]*radius,d[0]*radius];
 assert.equal(terrainPatchContact(a,am,segments,far),undefined);
 assert.equal(terrainPatchContact(a,am,segments,[0,0,0]),undefined);
});

test('visual skirts close the reference-sphere boundary without modifying physical triangles or contact',()=>{
 const id={face:4,level:4,x:8,y:8},surface=new Uint16Array(size*size*4);
 for(let i=3;i<surface.length;i+=4)surface[i]=0x3800;
 const tile={id,size,surface},plain=createTerrainPatchMesh(tile,core,gutter,radius,segments);
 const skirt=createTerrainPatchMesh(tile,core,gutter,radius,segments,true);
 assert.deepEqual(skirt.positions.subarray(0,plain.positions.length),plain.positions);
 assert.deepEqual(skirt.indices.subarray(0,plain.indices.length),plain.indices);
 assert.equal(skirt.positions.length-plain.positions.length,4*segments*3);
 assert.equal(skirt.indices.length-plain.indices.length,4*segments*6);
 for(let i=plain.positions.length/3;i<skirt.positions.length/3;i++)
   assert.ok(Math.abs(Math.hypot(...point(skirt,i))-radius*.998)<.1);
 assert.ok(skirt.indices.every(i=>i<skirt.positions.length/3));
 const q=point(plain,segments);
 assert.deepEqual(terrainPatchContact(id,skirt,segments,q),terrainPatchContact(id,plain,segments,q));
});
