import {prepareOptionalWasm} from '../../surface-wasm';
import {createTerrainTile} from '../../terrain';
import type {PlanetAppearance} from '../../space-scene';
import type {TerrainTileId} from './terrain-tiles';
export interface TerrainTileRequest{
  readonly id:number;
  readonly appearance:PlanetAppearance;
  readonly tile:TerrainTileId;
  readonly size:number;
  readonly gutter?:number;
}
export type TerrainTileResult={id:number;tile:ReturnType<typeof createTerrainTile>}|{id:number;error:string};
const ready=prepareOptionalWasm();
self.addEventListener('message',async({data}:MessageEvent<TerrainTileRequest>)=>{
  try{
    await ready;
    const tile=createTerrainTile(data.appearance,data.tile,data.size,undefined,data.gutter);
    const result:TerrainTileResult={id:data.id,tile};
    self.postMessage(result,{transfer:[tile.surface.buffer,...(tile.liquid?[tile.liquid.buffer]:[])]});
  }catch(error){
    const result:TerrainTileResult={id:data.id,error:String(error)};
    self.postMessage(result);
  }
});
