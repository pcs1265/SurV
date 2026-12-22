// Cube faces follow the existing WebGL cubemap order. Tile coordinates
// address a quadtree on one face; they do not select a different terrain
// model or create a second geological simulation.
export interface TerrainTileId{
  readonly face:number;
  readonly level:number;
  readonly x:number;
  readonly y:number;
}
export function validateTerrainTile(id:TerrainTileId){
  if(!Number.isInteger(id.face)||id.face<0||id.face>5||
    !Number.isInteger(id.level)||id.level<0||id.level>16||
    !Number.isInteger(id.x)||!Number.isInteger(id.y)||
    id.x<0||id.y<0||id.x>=2**id.level||id.y>=2**id.level)
    throw new RangeError('Invalid terrain tile');
}
export function terrainTileKey(id:TerrainTileId){
  validateTerrainTile(id);return [id.face,id.level,id.x,id.y].join(':');
}
export function terrainTileChildren(id:TerrainTileId):TerrainTileId[]{
  validateTerrainTile(id);if(id.level===16)return [];
  return [0,1,2,3].map(i=>({face:id.face,level:id.level+1,x:id.x*2+i%2,y:id.y*2+(i>>1)}));
}
export function terrainTileRegion(id:TerrainTileId,size:number){
  validateTerrainTile(id);
  if(!Number.isInteger(size)||size<2||size>256)throw new RangeError('Invalid terrain tile size');
  return {fullSize:size*2**id.level,offsetX:id.x*size,offsetY:id.y*size};
}
// Parents remain in the visible set until all four child resources are
// ready. The caller must keep the roots resident. No holes during loading.
export function selectReadyTerrainTiles(roots:readonly TerrainTileId[],
  refine:(id:TerrainTileId)=>boolean,ready:(id:TerrainTileId)=>boolean){
  const visible:TerrainTileId[]=[],requests:TerrainTileId[]=[];
  function visit(id:TerrainTileId){
    const children=refine(id)?terrainTileChildren(id):[];
    if(children.length){
      const missing=children.filter(c=>!ready(c));
      if(!missing.length){for(const child of children)visit(child);return;}
      requests.push(...missing);
    }
    visible.push(id);
  }
  for(const root of roots){validateTerrainTile(root);if(ready(root))visit(root);else requests.push(root);}
  return {visible,requests};
}


// Same axes as terrain.ts and WebGL cubemap sampling.
export function terrainCubeDirection(face:number,u:number,v:number):[number,number,number]{
  const scale=1/Math.hypot(1,u,v);
  switch(face){
    case 0:return [scale,-v*scale,-u*scale];
    case 1:return [-scale,-v*scale,u*scale];
    case 2:return [u*scale,scale,v*scale];
    case 3:return [u*scale,-scale,-v*scale];
    case 4:return [u*scale,-v*scale,scale];
    default:return [-u*scale,-v*scale,-scale];
  }
}
export function orderedTerrainTiles(level:number,view?:readonly [number,number,number]){
  validateTerrainTile({face:0,level,x:0,y:0});
  // This planner enumerates an entire replacement cube. Local adaptive
  // traversal uses selectReadyTerrainTiles instead.
  if(level>5)throw new RangeError('Full cube tile plan exceeds bounded depth');
  const n=2**level;
  const ranked:{id:TerrainTileId;score:number}[]=[];
  for(let face=0;face<6;face++)for(let y=0;y<n;y++)for(let x=0;x<n;x++){
    const [a,b,c]=terrainCubeDirection(face,2*(x+.5)/n-1,2*(y+.5)/n-1);
    ranked.push({id:{face,level,x,y},score:view?a*view[0]+b*view[1]+c*view[2]:0});
  }
  ranked.sort((a,b)=>b.score-a.score);
  return ranked.map(e=>e.id);
}
