import {compileRenderGraph,type RenderPass} from './render-graph';
import {ResourceVersions} from '../resources/resource-versions';

export interface PostprocessOperations {
  meter():void;
  extract():void;
  horizontal():void;
  vertical():void;
  composite():void;
}
export type BloomWork='disabled'|'reuse'|'rebuild';

// These are static topologies, compiled once rather than per display frame.
// The caller owns the physical attachments. In WebGL the extraction and
// final glare alias only AFTER the horizontal pass has finished reading it.
export function createPostprocessGraph(){
  const meter:RenderPass<PostprocessOperations>={id:'exposure-meter',reads:['capture'],writes:['meter-request'],
    execute:ops=>ops.meter()};
  const composite=(bloom:boolean):RenderPass<PostprocessOperations>=>({id:'display-composite',
    reads:bloom?['capture','meter-request','glow']:['capture','meter-request'],writes:['display'],execute:ops=>ops.composite()});
  const off=compileRenderGraph([meter,composite(false)],['capture'],['display']);
  const reuse=compileRenderGraph([meter,composite(true)],['capture','glow'],['display']);
  const rebuild=compileRenderGraph([
    meter,
    {id:'bloom-extract',reads:['capture','meter-request'],writes:['highlights'],execute:ops=>ops.extract()},
    {id:'bloom-horizontal',reads:['highlights'],writes:['horizontal'],execute:ops=>ops.horizontal()},
    {id:'bloom-vertical',reads:['horizontal'],writes:['glow'],execute:ops=>ops.vertical()},
    composite(true),
  ],['capture'],['display']);
  const versions=new ResourceVersions();
  return {
    execute(work:BloomWork,ops:PostprocessOperations,reusedCapture:boolean){
      if(!reusedCapture||versions.version('capture')===undefined)versions.publish('capture');
      if(work==='disabled')versions.invalidate('glow');
      const graph=work==='disabled'?off:work==='reuse'?reuse:rebuild;
      try{graph.execute(ops,versions);}
      catch(error){versions.invalidate('glow');throw error;}
      finally{
        // The physical highlights target has become glow; intermediate
        // contents are never advertised as persistent cache entries.
        versions.invalidate('highlights');versions.invalidate('horizontal');
      }
    },
    reset(){versions.clear();},
  };
}
