import { ResourceVersions } from '../resources/resource-versions';

export interface RenderPass<Context> {
  readonly id:string;
  readonly reads:readonly string[];
  readonly writes:readonly string[];
  readonly cache?:'inputs';
  readonly sideEffect?:boolean;
  execute(context:Context):void;
}
export interface ResourceLifetime {readonly first:number;readonly last:number;}

// Compile a static pass topology. Each logical resource version has one
// producer; a load/modify/store operation must declare a distinct output
// version. Persistent inputs and GPU feedback from earlier frames are imports.
// Physical texture aliasing is not inferred by this logical compiler.
export function compileRenderGraph<Context>(passes:readonly RenderPass<Context>[],
  imports:readonly string[],outputs:readonly string[]) {
  const external=new Set(imports),writers=new Map<string,RenderPass<Context>>();
  const ids=new Set<string>();
  // Own the topology so caller-side mutation cannot change compiled edges.
  const nodes=passes.map(p=>({...p,reads:[...p.reads],writes:[...p.writes]}));
  for(const pass of nodes){
    if(ids.has(pass.id))throw new Error('Duplicate pass: '+pass.id);
    ids.add(pass.id);
    if(pass.sideEffect&&pass.cache)throw new Error('Side effect cannot be cached: '+pass.id);
    if(!pass.writes.length&&!pass.sideEffect)throw new Error('Pass has no output: '+pass.id);
    for(const key of pass.writes){
      if(external.has(key)||writers.has(key))throw new Error('Multiple producers: '+key);
      if(pass.reads.includes(key))throw new Error('Read/write feedback: '+key);
      writers.set(key,pass);
    }
  }
  for(const pass of nodes)for(const key of pass.reads)
    if(!external.has(key)&&!writers.has(key))throw new Error('Missing input: '+key);
  const visiting=new Set<string>(),visited=new Set<string>(),ordered:RenderPass<Context>[]=[];
  function visit(pass:RenderPass<Context>){
    if(visited.has(pass.id))return;
    if(visiting.has(pass.id))throw new Error('Cyclic render graph: '+pass.id);
    visiting.add(pass.id);
    for(const key of pass.reads){const producer=writers.get(key);if(producer)visit(producer);}
    visiting.delete(pass.id);visited.add(pass.id);ordered.push(pass);
  }
  for(const pass of nodes)visit(pass);
  const needed=new Set<string>();
  function requirePass(pass:RenderPass<Context>){
    if(needed.has(pass.id))return;
    needed.add(pass.id);
    for(const key of pass.reads){const producer=writers.get(key);if(producer)requirePass(producer);}
  }
  for(const key of outputs){
    const producer=writers.get(key);
    if(producer)requirePass(producer);
    else if(!external.has(key))throw new Error('Missing graph output: '+key);
  }
  for(const pass of nodes)if(pass.sideEffect)requirePass(pass);
  const active=ordered.filter(p=>needed.has(p.id));
  const lifetimes=new Map<string,ResourceLifetime>();
  const usedImports=new Set<string>();
  function touch(key:string,index:number){
    const old=lifetimes.get(key);
    lifetimes.set(key,{first:old?.first??index,last:index});
    if(external.has(key))usedImports.add(key);
  }
  active.forEach((pass,index)=>{for(const key of pass.reads)touch(key,index);for(const key of pass.writes)touch(key,index);});
  for(const key of outputs)touch(key,active.length);
  // Cache only explicitly opted-in deterministic passes with persistent
  // outputs. An external invalidation or overwrite forces recomputation.
  const histories=new WeakMap<ResourceVersions,Map<string,readonly number[]>>();
  return {
    order:Object.freeze(active.map(pass=>pass.id)),
    lifetimes:lifetimes as ReadonlyMap<string,ResourceLifetime>,
    execute(context:Context,versions:ResourceVersions){
      for(const key of usedImports)if(versions.version(key)===undefined)throw new Error('Unavailable graph import: '+key);
      let history=histories.get(versions);
      if(!history){history=new Map();histories.set(versions,history);}
      for(const pass of active){
        const keys=pass.cache?[...pass.reads,...pass.writes]:undefined;
        if(keys){
          const old=history.get(pass.id);
          if(old&&keys.every((key,i)=>versions.version(key)===old[i]))continue;
        }
        // Failed or partial writes must not leave a previously valid output.
        for(const key of pass.writes)versions.invalidate(key);
        pass.execute(context);
        for(const key of pass.writes)versions.publish(key);
        if(keys)history.set(pass.id,keys.map(key=>versions.version(key)!));
      }
    },
  };
}
