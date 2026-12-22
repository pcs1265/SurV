import test from 'node:test';
import assert from 'node:assert/strict';
import {terrainCubeDirection,terrainTileKey} from '../../src/engine/streaming/terrain-tiles.ts';
import {terrainFaceUv,terrainPageDemand,terrainPageOffset,TerrainPageTable,terrainPageSlots,terrainPageTargetLevel} from '../../src/engine/streaming/terrain-pages.ts';
test('page addressing matches cubemap axes; ancestors precede each fine page',()=>{
 for(let face=0;face<6;face++){
   const uv=terrainFaceUv(terrainCubeDirection(face,.3,-.6));
   assert.equal(uv.face,face);assert.ok(Math.abs(uv.u-.65)<1e-12);assert.ok(Math.abs(uv.v-.2)<1e-12);
 }
 const demand=terrainPageDemand([0,0,1]);
 assert.ok(demand.length<=terrainPageSlots);
 assert.deepEqual(demand.slice(0,3).map(id=>[id.level,id.x,id.y]),[[2,2,2],[3,4,4],[4,8,8]]);
 const keys=demand.map(terrainTileKey);
 assert.equal(new Set(keys).size,demand.length);
 for(const [i,id] of demand.entries())if(id.level>2)assert.ok(keys.slice(0,i).includes(terrainTileKey({...id,level:id.level-1,x:id.x>>1,y:id.y>>1})));
 assert.ok(terrainPageDemand(terrainCubeDirection(4,.999,0)).some(id=>id.face!==4));
 assert.equal(terrainPageTargetLevel(0),4);
 assert.equal(terrainPageTargetLevel(.002),3);
 assert.equal(terrainPageTargetLevel(.01),2);
 assert.ok(terrainPageDemand([0,0,1],2).every(id=>id.level===2));
});
test('all page table addresses are unique across six faces and three levels',()=>{
 const addresses=new Set(),length=new TerrainPageTable().bytes.length;
 for(let face=0;face<6;face++)for(let level=2;level<=4;level++)for(let y=0;y<2**level;y++)for(let x=0;x<2**level;x++){
   const offset=terrainPageOffset({face,level,x,y});assert.ok(!addresses.has(offset));
   assert.ok(offset<length);addresses.add(offset);
 }
});
test('page table never overwrites a pinned page and clears old address before reuse',()=>{
 const table=new TerrainPageTable(),demand=Array.from({length:terrainPageSlots},(_,x)=>({face:4,level:4,x,y:0})),pins=new Set(demand.map(terrainTileKey));
 for(const id of demand){const slot=table.allocate(id,pins);table.publish(id,slot);}
 assert.equal(table.count,terrainPageSlots);
 const next=terrainPageDemand([0,0,-1])[0];
 assert.equal(table.allocate(next,pins),undefined);
 pins.delete(terrainTileKey(demand[0]));
 const slot=table.allocate(next,pins);
 assert.equal(table.bytes[terrainPageOffset(demand[0])],0);
 table.publish(next,slot);assert.equal(table.bytes[terrainPageOffset(next)],slot+1);
 table.clear();assert.equal(table.count,0);assert.ok(table.bytes.every(x=>x===0));
});
