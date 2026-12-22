import test from 'node:test';
import assert from 'node:assert/strict';
import {createTerrainHeightField,createTerrainPatchMesh} from '../../src/engine/streaming/terrain-mesh.ts';
import {createTerrainTile,terrainRelief} from '../../src/terrain.ts';
const size=10,gutter=1,stored=size+2*gutter;
const id={face:4,level:2,x:1,y:1};
function constant(tileId,half){
 const surface=new Uint16Array(stored*stored*4);
 for(let i=3;i<surface.length;i+=4)surface[i]=half;
 return {id:tileId,size:stored,surface};
}
const absolute=(m,i)=>m.anchorMeters.map((a,k)=>a+m.positions[i*3+k]);
test('metric patch uses the same half-float height and outward winding on all six faces',()=>{
 const radius=6371000,segments=4;
 for(let face=0;face<6;face++){
   const tile=constant({...id,face},0x3800),height=createTerrainHeightField(tile,size,gutter);
   assert.equal(height(.5,.5),.5);assert.equal(height(0,1),.5);
   const mesh=createTerrainPatchMesh(tile,size,gutter,radius,segments);
   assert.equal(mesh.positions.length,75);assert.equal(mesh.indices.length,96);
   for(let i=0;i<25;i++)assert.ok(Math.abs(Math.hypot(...absolute(mesh,i))-radius*(1+.5*terrainRelief.heightScale))<.2);
   const [a,b,c]=[...mesh.indices.slice(0,3)].map(i=>absolute(mesh,i));
   const u=b.map((v,i)=>v-a[i]),v=c.map((n,i)=>n-a[i]),cross=[u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]];
   assert.ok(cross.reduce((sum,n,i)=>sum+n*a[i],0)>0);
 }
});
test('equal-LOD neighbour patches share height and metric edges on the same cube face',()=>{
 const appearance={terrain:'rock',seed:17},a=createTerrainTile(appearance,id,size,undefined,gutter);
 const b=createTerrainTile(appearance,{...id,x:2},size,undefined,gutter);
 const ah=createTerrainHeightField(a,size,gutter),bh=createTerrainHeightField(b,size,gutter);
 const radius=6371000,segments=8,am=createTerrainPatchMesh(a,size,gutter,radius,segments),bm=createTerrainPatchMesh(b,size,gutter,radius,segments);
 for(let y=0;y<=segments;y++){
   assert.equal(ah(1,y/segments),bh(0,y/segments));
   const av=absolute(am,y*(segments+1)+segments),bv=absolute(bm,y*(segments+1));
   assert.ok(Math.hypot(...av.map((n,i)=>n-bv[i]))<.3);
 }
});
test('invalid payloads, sample coordinates and mesh dimensions are rejected',()=>{
 assert.throws(()=>createTerrainHeightField(constant(id,0x7c00),size,gutter),/Invalid normalized/);
 const tile=constant(id,0);
 assert.throws(()=>createTerrainHeightField(tile,size,0),/Invalid terrain height/);
 assert.throws(()=>createTerrainHeightField(tile,size,gutter)(1.1,0),/Invalid terrain sample/);
 assert.throws(()=>createTerrainPatchMesh(tile,size,gutter,0),/Invalid terrain mesh/);
});
