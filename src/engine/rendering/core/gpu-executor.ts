import {createFrameCompletion} from '../../../frame-completion';
import {createGpuTaskScheduler} from '../../../gpu-task-scheduler';
import {createFrameGraph,type FrameOperations} from '../graph/frame-graph';

// One owner of frame admission, the foreground graph and the optional
// resource queue. Separate fences keep optional work bounded even when
// several display submissions are permitted. No blocking GPU wait.
export function createGpuExecutor(gl:WebGL2RenderingContext){
  const completion=createFrameCompletion(gl);
  const resources=createGpuTaskScheduler(gl);
  const frame=createFrameGraph();
  return {
    resources,
    admit(time:number,highRefresh:boolean){
      if(!completion.canSubmitObservation(time,highRefresh))return undefined;
      return {allowBackground:completion.canScheduleBackgroundWork(time)};
    },
    execute(ops:FrameOperations){frame.execute(ops);},
    submit:completion.submit,
    snapshot:completion.snapshot,
    resetMetrics:completion.resetMetrics,
    reset(contextLost=gl.isContextLost()){
      frame.reset();
      completion.reset(contextLost);
      // Do not forget a live optional fence on a mere visibility change.
      // Resource owners cancel obsolete work; actual context loss drops it.
      if(contextLost)resources.reset();
    },
  };
}
