import {compileRenderGraph,type RenderPass} from './render-graph';
import {ResourceVersions} from '../resources/resource-versions';

export interface SystemOperations {
  prepare():void;
  transport():void;
  background():void;
  geometry():void;
  resourcePlan():void;
}

// Preserve the existing shared depth buffer and transparent draw ordering.
// The background and geometry write different logical versions of the
// same capture. Geometry loads the attachments rather than sampling them.
export function createSystemGraph(){
  const passes:RenderPass<SystemOperations>[]=[
    {id:'system-preparation',reads:['frame'],writes:['visibility'],execute:o=>o.prepare()},
    {id:'atmosphere-transport',reads:['visibility'],writes:['transport-ready'],execute:o=>o.transport()},
    {id:'system-background',reads:['visibility','transport-ready'],writes:['background'],execute:o=>o.background()},
    {id:'system-geometry',reads:['background','transport-ready','visibility'],writes:['scene'],execute:o=>o.geometry()},
    {id:'resource-demand',reads:['scene','visibility'],writes:['resource-plan'],execute:o=>o.resourcePlan()},
  ];
  const graph=compileRenderGraph(passes,['frame'],['scene','resource-plan']);
  const versions=new ResourceVersions();
  return {
    execute(ops:SystemOperations){
      versions.publish('frame');
      graph.execute(ops,versions);
    },
    reset(){versions.clear();},
  };
}
