const scales = [1, .84, .71, .60, .50, .42, .35, .29, .24, .20, .16, .125];
const frameBudget = 1000 / 60;
const resumeQualityAfterMs = 160;

export function createFrameQuality(gl: WebGL2RenderingContext, settle: (redraw: boolean) => boolean) {
  let timerExtension = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  let query: { handle: WebGLQuery; level: number; pendingFrames: number } | undefined;
  let level = 0;
  let slow = 0, fast = 0;
  let previousTime: number | undefined;
  let previousWork = 0;
  let idleTimer: number | undefined;

  return {
    begin(time: number) {
      window.clearTimeout(idleTimer);
      const interval = previousTime === undefined ? 0 : time - previousTime;
      let gpuTime = 0;
      if (query && gl.getQueryParameter(query.handle, gl.QUERY_RESULT_AVAILABLE)) {
        if (query.level === level && timerExtension && !gl.getParameter(timerExtension.GPU_DISJOINT_EXT)) {
          gpuTime = gl.getQueryParameter(query.handle, gl.QUERY_RESULT) / 1e6;
        }
        gl.deleteQuery(query.handle);
        query = undefined;
      }
      if (interval > 0) {
        const gpuDelay = query && ++query.pendingFrames >= 3 ? frameBudget * 1.3 : 0;
        const frameTime = Math.max(gpuTime, gpuDelay, previousWork, interval);
        if (frameTime > frameBudget * 1.15 || gpuTime > frameBudget * .9) {
          fast = 0;
          slow++;
          if ((slow >= 2 || frameTime > frameBudget * 2) && level < scales.length - 1) {
            const target = scales[level] * Math.sqrt(frameBudget / Math.max(frameBudget, frameTime));
            do { level++; } while (level < scales.length - 1 && scales[level] > target * 1.2);
            slow = 0;
          }
        } else {
          slow = 0;
          if (++fast >= 90 && level > 0) {
            level--;
            fast = 0;
          }
        }
      }
      previousTime = time;
      const scale = interval > 0 ? scales[level] : 1;
      const handle = timerExtension && !query ? gl.createQuery() : null;
      if (handle && timerExtension) {
        query = { handle, level: scale === 1 ? 0 : level, pendingFrames: 0 };
        gl.beginQuery(timerExtension.TIME_ELAPSED_EXT, handle);
      }
      const started = performance.now();
      return {
        scale,
        end() {
          if (handle && timerExtension) gl.endQuery(timerExtension.TIME_ELAPSED_EXT);
          previousWork = performance.now() - started;
          idleTimer = window.setTimeout(() => {
            if (!settle(scale < 1)) return;
            previousTime = undefined;
            slow = fast = 0;
          }, resumeQualityAfterMs);
        },
      };
    },
    reset(contextLost = false) {
      window.clearTimeout(idleTimer);
      if (query && !contextLost) gl.deleteQuery(query.handle);
      query = undefined;
      previousTime = undefined;
      previousWork = 0;
      slow = fast = 0;
      if (contextLost) level = 0;
      timerExtension = contextLost ? null : gl.getExtension('EXT_disjoint_timer_query_webgl2');
    },
  };
}
