import test from 'node:test';
import assert from 'node:assert/strict';
import {createTerrainTile,createGlobeTexture,createTiledGlobeTexture} from '../../src/terrain.ts';
import {terrainTileChildren,terrainTileKey,terrainTileRegion,selectReadyTerrainTiles,orderedTerrainTiles} from '../../src/engine/streaming/terrain-tiles.ts';
const root={face:4,level:0,x:0,y:0};
test('tile payload is byte-identical to the corresponding full face region',()=>{
 for(const terrain of ['rock','ocean']){
   const appearance={terrain,seed:17},size=10;
   // width 64 yields face size 20, matching the four level-one tiles.
   const globe=createGlobeTexture(appearance,64);
   for(const id of terrainTileChildren(root)){
     const tile=createTerrainTile(appearance,id,size);
     for(let row=0;row<size;row++){
       const offset=((id.y*size+row)*globe.size+id.x*size)*4;
       assert.deepEqual(tile.surface.subarray(row*size*4,(row+1)*size*4),globe.faces[id.face].subarray(offset,offset+size*4));
       if(terrain==='ocean')assert.deepEqual(tile.liquid.subarray(row*size*4,(row+1)*size*4),globe.liquidFaces[id.face].subarray(offset,offset+size*4));
     }
   }
 }
});
test('tile addressing validates bounds and keeps parent until all children are ready',()=>{
 const children=terrainTileChildren(root),keys=new Set([terrainTileKey(root),...children.slice(0,3).map(terrainTileKey)]);
 const ready=id=>keys.has(terrainTileKey(id)),refine=id=>id.level===0;
 assert.deepEqual(selectReadyTerrainTiles([root],refine,ready),{visible:[root],requests:[children[3]]});
 keys.add(terrainTileKey(children[3]));
 assert.deepEqual(selectReadyTerrainTiles([root],refine,ready),{visible:children,requests:[]});
 assert.deepEqual(terrainTileRegion(children[3],64),{fullSize:128,offsetX:64,offsetY:64});
 assert.throws(()=>terrainTileRegion({...root,x:1},64),/Invalid/);
 assert.throws(()=>createTerrainTile({terrain:'gas',seed:0},root,64),/Gas/);
});

test('camera-facing tiles are prioritized without changing the complete cube coverage',()=>{
 const tiles=orderedTerrainTiles(2,[1,0,0]);
 assert.equal(tiles[0].face,0);assert.equal(tiles.at(-1).face,1);
 assert.equal(new Set(tiles.map(terrainTileKey)).size,96);
 assert.equal(orderedTerrainTiles(2,[0,0,-1])[0].face,5);
});
test('production tiled assembly preserves every texel, including liquid and mip source bytes',()=>{
 // 320 generator width gives 100 texels per face, split into 50px tiles.
 const appearance={terrain:'ocean',seed:17};
 assert.deepEqual(createTiledGlobeTexture(appearance,320,[0,0,1]),createGlobeTexture(appearance,320));
});
