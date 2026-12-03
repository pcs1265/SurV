const detailLevels = [1, .82, .66, .52, .4];
const frameBudget = 1000 / 30;
const initialLevel = 2;
const idleGap = 250;

export function createFrameQuality(gl: WebGL2RenderingContext, conservativeStartup = false) {
  let timer = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  let query: { handle: WebGLQuery; level: number; pendingFrames: number } | undefined;
  let level = initialLevel + Number(conservativeStartup);
  let slow = 0, fast = 0;
  let previousTime: number | undefined;
  let previousWork = 0;

  return {
    begin(time: number, requestedAt: number, slowPlayback: boolean) {
      const interval = previousTime === undefined ? 0 : time - previousTime;
      let gpuTime = 0;
      if (query && gl.getQueryParameter(query.handle, gl.QUERY_RESULT_AVAILABLE)) {
        if (query.level === level && timer && !gl.getParameter(timer.GPU_DISJOINT_EXT)) {
          gpuTime = gl.getQueryParameter(query.handle, gl.QUERY_RESULT) / 1e6;
        }
        gl.deleteQuery(query.handle);
        query = undefined;
      }
      const work = Math.max(gpuTime, previousWork);
      const dispatchDelay = time - requestedAt;
      const consecutive = interval > 0 && interval < idleGap;
      const inMotion = consecutive && !slowPlayback;
      const gpuDelay = query && ++query.pendingFrames >= 3;
      if (consecutive || work > frameBudget * .9 || dispatchDelay > frameBudget || gpuDelay) {
        const frameTime = Math.max(work, dispatchDelay, inMotion ? interval : 0);
        if (frameTime > frameBudget * 1.35 || work > frameBudget * .9 || gpuDelay) {
          fast = 0;
          if (++slow >= 2 || frameTime > frameBudget * 2) {
            level = Math.min(detailLevels.length - 1, level + (frameTime > frameBudget * 2 ? 2 : 1));
            slow = 0;
          }
        } else if (frameTime < frameBudget * .8) {
          slow = 0;
          // Real-time playback intentionally leaves a gap between frames.
          if (++fast >= (slowPlayback ? 16 : 90) && level > 0) {
            level--;
            fast = 0;
          }
        } else {
          slow = fast = 0;
        }
      } else {
        slow = fast = 0;
      }
      previousTime = time;
      const handle = timer && !query ? gl.createQuery() : null;
      if (handle && timer) {
        query = { handle, level, pendingFrames: 0 };
        gl.beginQuery(timer.TIME_ELAPSED_EXT, handle);
      }
      const started = performance.now();
      return {
        detail: detailLevels[level],
        end() {
          if (handle && timer && !gl.isContextLost()) gl.endQuery(timer.TIME_ELAPSED_EXT);
          previousWork = performance.now() - started;
        },
      };
    },
    reset(contextLost = false, reduceDetail = false) {
      if (query && !contextLost) gl.deleteQuery(query.handle);
      query = undefined;
      previousTime = undefined;
      previousWork = 0;
      slow = fast = 0;
      if (reduceDetail) level = detailLevels.length - 1;
      timer = contextLost ? null : gl.getExtension('EXT_disjoint_timer_query_webgl2');
    },
  };
}
