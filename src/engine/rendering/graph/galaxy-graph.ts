import {compileRenderGraph,type RenderPass} from './render-graph';
import {ResourceVersions} from '../resources/resource-versions';

export interface GalaxyOperations {
  reference():void;
  observer():void;
  prepareView():void;
  integrate():void;
  composite():void;
}

// Both modes share the reference column and observer pose; the panorama
// intentionally excludes point sprites and does not need a view cull.
// The operations own existing physical caches; the graph does not claim
// that an optional observer-column bake happened on every call.
export function createGalaxyGraph(){
  const reference:RenderPass<GalaxyOperations>={id:'reference-column',reads:['medium'],writes:['reference-ready'],execute:o=>o.reference()};
  const observer:RenderPass<GalaxyOperations>={id:'observer',reads:['view','reference-ready'],writes:['observer-state'],execute:o=>o.observer()};
  const prepare:RenderPass<GalaxyOperations>={id:'view-preparation',reads:['observer-state'],writes:['view-state'],execute:o=>o.prepareView()};
  const integrate:RenderPass<GalaxyOperations>={id:'diffuse-integration',reads:['medium','view-state'],writes:['diffuse-ready'],execute:o=>o.integrate()};
  const compose:RenderPass<GalaxyOperations>={id:'sky-composite',reads:['diffuse-ready','observer-state','view-state'],writes:['sky'],execute:o=>o.composite()};
  const graph=compileRenderGraph([reference,observer,prepare,integrate,compose],['medium','view'],['sky']);
  const versions=new ResourceVersions();
  return {
    execute(ops:GalaxyOperations){
      if(versions.version('medium')===undefined)versions.publish('medium');
      versions.publish('view');
      graph.execute(ops,versions);
    },
    reset(){versions.clear();},
  };
}
