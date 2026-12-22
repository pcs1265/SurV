import {prepareOptionalWasm} from '../../surface-wasm';
import {createTerrainTile} from '../../terrain';
import {createTerrainPatchMesh,type TerrainPatchMesh} from './terrain-mesh';
import type {PlanetAppearance} from '../../space-scene';
import type {TerrainTileId} from './terrain-tiles';
export interface TerrainTileRequest{
  readonly id:number;
  readonly appearance:PlanetAppearance;
  readonly tile:TerrainTileId;
  readonly size:number;
  readonly gutter?:number;
  readonly mesh?:{radiusMeters:number;segments:number;skirt?:boolean};
}
export type TerrainTileResult={id:number;tile:ReturnType<typeof createTerrainTile>;mesh?:TerrainPatchMesh}|{id:number;error:string};
const ready=prepareOptionalWasm();
self.addEventListener('message',async({data}:MessageEvent<TerrainTileRequest>)=>{
  try{
    await ready;
    const tile=createTerrainTile(data.appearance,data.tile,data.size,undefined,data.gutter);
    const mesh=data.mesh?createTerrainPatchMesh(tile,data.size,data.gutter??0,data.mesh.radiusMeters,data.mesh.segments,data.mesh.skirt):undefined;
    const result:TerrainTileResult={id:data.id,tile,mesh};
    self.postMessage(result,{transfer:[tile.surface.buffer,...(tile.liquid?[tile.liquid.buffer]:[]),...(mesh?[mesh.positions.buffer,mesh.indices.buffer]:[])]});
  }catch(error){
    const result:TerrainTileResult={id:data.id,error:String(error)};
    self.postMessage(result);
  }
});
