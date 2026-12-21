import {compileRenderGraph,type RenderPass} from './render-graph';
import {ResourceVersions} from '../resources/resource-versions';

export interface FrameOperations {
  capture():void;
  present():void;
  annotations():void;
  resources():void;
}

// A frame graph connects the already compiled domain graphs. The
// capture token denotes a valid current HDR image, whether rendered or
// reused. Display annotations load the presented framebuffer, not HDR.
export function createFrameGraph(){
  const passes:RenderPass<FrameOperations>[]=[
    {id:'frame-capture',reads:['frame'],writes:['hdr-ready'],execute:o=>o.capture()},
    {id:'frame-postprocess',reads:['hdr-ready'],writes:['display'],execute:o=>o.present()},
    {id:'frame-annotations',reads:['display'],writes:['annotated-display'],execute:o=>o.annotations()},
    {id:'frame-resource-service',reads:['annotated-display'],writes:[],sideEffect:true,execute:o=>o.resources()},
  ];
  const graph=compileRenderGraph(passes,['frame'],['annotated-display']);
  const versions=new ResourceVersions();
  return {
    execute(ops:FrameOperations){versions.publish('frame');graph.execute(ops,versions);},
    reset(){versions.clear();},
  };
}
