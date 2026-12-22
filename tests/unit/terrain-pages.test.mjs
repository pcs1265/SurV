import test from 'node:test';
import assert from 'node:assert/strict';
import {terrainCubeDirection,terrainTileKey} from '../../src/engine/streaming/terrain-tiles.ts';
import {terrainFaceUv,terrainPageDemand,terrainPageOffset,TerrainPageTable,terrainPageSlots} from '../../src/engine/streaming/terrain-pages.ts';
test('page addressing matches the existing cubemap axes and near-camera demand is bounded',()=>{
 for(let face=0;face<6;face++){
   const uv=terrainFaceUv(terrainCubeDirection(face,.3,-.6));
   assert.equal(uv.face,face);assert.ok(Math.abs(uv.u-.65)<1e-12);assert.ok(Math.abs(uv.v-.2)<1e-12);
 }
 const demand=terrainPageDemand([0,0,1]);
 assert.equal(demand.length,8);assert.equal(demand[0].face,4);assert.equal(demand[0].x,8);
 assert.equal(new Set(demand.map(terrainTileKey)).size,8);
});
test('page table never overwrites a pinned page and clears the old address before reuse',()=>{
 const table=new TerrainPageTable(),demand=terrainPageDemand([0,0,1]),pins=new Set(demand.map(terrainTileKey));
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
