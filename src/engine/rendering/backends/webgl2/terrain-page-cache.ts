import {DataArrayTexture,DataTexture,HalfFloatType,LinearFilter,NearestFilter,type BufferGeometry,type WebGLRenderer} from 'three';
import {liquidMaterialChannels} from '../../../../liquid-reflection';
import type {PlanetAppearance,Vec3} from '../../../../space-scene';
import type {GpuResourceTask} from '../../../../gpu-task-scheduler';
import {TerrainPageTable,terrainPageDemand,terrainPageGrid,terrainPageRows,terrainPageSize,terrainPageGutter,terrainPageStorageSize,terrainPageSlots,terrainPageTargetLevel,terrainPageLevel} from '../../../streaming/terrain-pages';
import {terrainTileKey,type TerrainTileId} from '../../../streaming/terrain-tiles';
import {terrainPatchCounts} from '../../../streaming/terrain-mesh';
import {terrainPatchGeometry,type ResidentTerrainPatch} from './terrain-patch-layer';
import type {TerrainTileRequest,TerrainTileResult} from '../../../streaming/terrain-tile-worker';

export function createTerrainPageCache(renderer:WebGLRenderer,wake:()=>void,changed:()=>void,uploadGeometry?:(geometry:BufferGeometry)=>void){
  const table=new TerrainPageTable();
  const stride=terrainPageStorageSize*terrainPageStorageSize*4;
  const liquidStride=terrainPageStorageSize*terrainPageStorageSize*liquidMaterialChannels;
  let atlas:DataArrayTexture|undefined,liquidAtlas:DataArrayTexture|undefined,pages:DataTexture|undefined;
  let owner:string|undefined,appearance:PlanetAppearance|undefined,patchRadius=0;
  const patches=new Map<number,ResidentTerrainPatch>();
  const patchSegments=64,patchCounts=terrainPatchCounts(patchSegments,true);
  function dropPatch(slot:number){patches.get(slot)?.geometry.dispose();patches.delete(slot);}
  let demand:TerrainTileId[]=[],wanted=new Set<string>();
  let worker:Worker|undefined,serial=0,job:TerrainTileRequest|undefined,result:TerrainTileResult|undefined;
  let unavailable=false;
  const failed=new Set<string>();
  const supported=renderer.capabilities.maxTextureSize>=terrainPageRows
    &&renderer.capabilities.maxTextureSize>=terrainPageStorageSize;
  function cancel(){
    if(job){worker?.terminate();worker=undefined;}
    job=result=undefined;
  }
  function clear(){
    cancel();owner=appearance=undefined;patchRadius=0;demand=[];wanted.clear();failed.clear();table.clear();
    for(const slot of patches.keys())dropPatch(slot);
    atlas?.dispose();liquidAtlas?.dispose();pages?.dispose();atlas=liquidAtlas=undefined;pages=undefined;
  }
  function ensure(){
    if(!atlas){
      atlas=new DataArrayTexture(new Uint16Array(stride*terrainPageSlots),terrainPageStorageSize,terrainPageStorageSize,terrainPageSlots);
      atlas.type=HalfFloatType;atlas.internalFormat='RGBA16F';atlas.minFilter=atlas.magFilter=LinearFilter;
      atlas.generateMipmaps=false;atlas.needsUpdate=true;
      if(appearance?.terrain==='ocean'){
        liquidAtlas=new DataArrayTexture(new Uint8Array(liquidStride*terrainPageSlots),terrainPageStorageSize,terrainPageStorageSize,terrainPageSlots);
        liquidAtlas.internalFormat='RGBA8';liquidAtlas.minFilter=liquidAtlas.magFilter=LinearFilter;
        liquidAtlas.generateMipmaps=false;liquidAtlas.needsUpdate=true;
      }
      pages=new DataTexture(table.bytes,terrainPageGrid,terrainPageRows);
      pages.minFilter=pages.magFilter=NearestFilter;pages.generateMipmaps=false;pages.needsUpdate=true;
    }
  }
  function start(tile:TerrainTileId){
    try{
      if(!worker){
        const next=new Worker(new URL('../../../streaming/terrain-tile-worker.ts',import.meta.url),{type:'module'});
        worker=next;
        next.onmessage=({data}:MessageEvent<TerrainTileResult>)=>{
          if(worker!==next||!job||data.id!==job.id)return;
          result=data;wake();
        };
        const fail=()=>{if(worker!==next)return;unavailable=true;cancel();wake();};
        next.onerror=fail;next.onmessageerror=fail;
      }
      job={id:++serial,appearance:appearance!,tile,size:terrainPageSize,gutter:terrainPageGutter,
        mesh:patchRadius>0&&tile.level===terrainPageLevel?{radiusMeters:patchRadius,segments:patchSegments,skirt:true}:undefined};
      worker.postMessage(job);
    }catch{unavailable=true;cancel();}
  }
  return {
    get bytes(){return atlas?stride*terrainPageSlots*2+table.bytes.byteLength+(liquidAtlas?liquidStride*terrainPageSlots:0)
      +patches.size*(patchCounts.vertices*12+patchCounts.indices*4):0;},
    get patches(){return [...patches.values()].filter(p=>wanted.has(terrainTileKey(p.id)));},
    get textures(){return table.count&&atlas&&pages?{atlas,pages,liquidAtlas}:undefined;},
    get owner(){return owner;},
    prepare(key:string|undefined,planet:PlanetAppearance|undefined,direction:Vec3|undefined,uvPerPixel=0,radiusMeters=0){
      if(!supported||unavailable||!key||!planet||!direction){if(owner)clear();return;}
      if(owner!==key||patchRadius!==radiusMeters){clear();owner=key;appearance=planet;patchRadius=radiusMeters;}
      demand=terrainPageDemand(direction,terrainPageTargetLevel(uvPerPixel));wanted=new Set(demand.map(terrainTileKey));
      for(const tile of demand)table.touch(tile);
      for(const key of failed)if(!wanted.has(key))failed.delete(key);
      if(job&&!wanted.has(terrainTileKey(job.tile)))cancel();
    },
    collect(tasks:GpuResourceTask[],allowed:boolean){
      if(!owner||unavailable)return;
      if(result&&job){
        const current=job,ready=result;
        tasks.push({key:'terrain-page-upload',priority:2,run(){
          if(job!==current||result!==ready)return;
          job=result=undefined;
          const key=terrainTileKey(current.tile);
          if(!wanted.has(key))return;
          if('error' in ready||ready.tile.size!==terrainPageStorageSize||terrainTileKey(ready.tile.id)!==key||ready.tile.surface.length!==stride||
            (appearance?.terrain==='ocean'?ready.tile.liquid?.length!==liquidStride:ready.tile.liquid!==undefined)||
            (current.mesh&&(!ready.mesh||ready.mesh.positions.length!==patchCounts.vertices*3||ready.mesh.indices.length!==patchCounts.indices))){
            failed.add(key);wake();return;
          }
          const slot=table.allocate(current.tile,wanted);if(slot===undefined)return;
          try{
            dropPatch(slot);
            ensure();
            (atlas!.image.data as Uint16Array).set(ready.tile.surface,slot*stride);
            atlas!.addLayerUpdate(slot);atlas!.needsUpdate=true;
            renderer.initTexture(atlas!);
            // Publish the address only after BOTH matching payloads are uploaded.
            if(liquidAtlas){
              (liquidAtlas.image.data as Uint8Array).set(ready.tile.liquid!,slot*liquidStride);
              liquidAtlas.addLayerUpdate(slot);liquidAtlas.needsUpdate=true;
              renderer.initTexture(liquidAtlas);
            }
            if(current.mesh&&ready.mesh){
              const geometry=terrainPatchGeometry(ready.mesh);
              patches.set(slot,{id:current.tile,anchorMeters:ready.mesh.anchorMeters,geometry,segments:patchSegments});
              uploadGeometry?.(geometry);
            }
            table.publish(current.tile,slot);
            pages!.needsUpdate=true;renderer.initTexture(pages!);
          }catch(error){clear();unavailable=true;changed();throw error;}
          changed();
        }});
      }else if(!job){
        const next=demand.find(t=>!table.has(t)&&!failed.has(terrainTileKey(t)));
        if(next){if(allowed)start(next);else wake();}
      }
    },
    pause:cancel,
    clear,
    dispose(){clear();worker?.terminate();worker=undefined;},
  };
}
