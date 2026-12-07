const detailLevels = [1, .82, .66, .52, .4];
const frameBudget = 1000 / 30;
const interactionGpuBudget = 7;
const interactionScales = [1, .9, .8, .75, .67, .6, .5, .42];
const initialLevel = 2;
const idleGap = 250;

interface FrameQuery {
  scene: WebGLQuery;
  post?: WebGLQuery;
  level: number;
  resolution: number;
  adaptiveResolution: boolean;
  pendingFrames: number;
  frameTime: number;
}

export function createFrameQuality(gl: WebGL2RenderingContext, conservativeStartup = false) {
  let timer = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  let query: FrameQuery | undefined;
  let completed: { level: number; total: number; scene?: number; post?: number; frameTime: number } | undefined;
  let pendingDuration = 0;
  let resolutionDuration = 0;
  let resolution = 0, underBudget = 0;
  let level = initialLevel + Number(conservativeStartup);
  let slow = 0, fast = 0;
  let previousTime: number | undefined;
  let previousWork = 0;

  function releaseQuery() {
    if (!query) return;
    gl.deleteQuery(query.scene);
    if (query.post) gl.deleteQuery(query.post);
    query = undefined;
  }

  function pollQuery() {
    if (!query || !timer || !gl.getQueryParameter(query.scene, gl.QUERY_RESULT_AVAILABLE)
      || (query.post && !gl.getQueryParameter(query.post, gl.QUERY_RESULT_AVAILABLE))) return;
    if (gl.getParameter(timer.GPU_DISJOINT_EXT)) {
      completed = undefined;
    } else {
      const duration = gl.getQueryParameter(query.scene, gl.QUERY_RESULT) / 1e6;
      const post = query.post ? gl.getQueryParameter(query.post, gl.QUERY_RESULT) / 1e6 : undefined;
      completed = {
        level: query.level, total: duration + (post ?? 0), scene: post === undefined ? undefined : duration,
        post, frameTime: query.frameTime,
      };
      if (query.level === level) pendingDuration = completed.total;
      if (query.adaptiveResolution && query.resolution === resolution) resolutionDuration = completed.total;
    }
    releaseQuery();
  }

  return {
    getGpuTiming() {
      if (!gl.isContextLost()) pollQuery();
      return { supported: Boolean(timer), timing: completed };
    },
    begin(time: number, requestedAt: number, slowPlayback: boolean, profile = false, adaptiveResolution = false) {
      const interval = previousTime === undefined ? 0 : time - previousTime;
      pollQuery();
      const gpuTime = pendingDuration;
      pendingDuration = 0;
      if (adaptiveResolution && resolutionDuration > 0) {
        const scale = interactionScales[resolution];
        if (resolutionDuration > interactionGpuBudget) {
          // Pixel work scales with area. Round down to a stable allocation
          // bracket and recover slowly so isolated fast frames do not thrash.
          const proposed = scale * Math.sqrt(interactionGpuBudget / resolutionDuration);
          const next = interactionScales.findIndex(value => value <= proposed);
          resolution = next === -1 ? interactionScales.length - 1 : next;
          underBudget = 0;
        } else if (resolution > 0
          && resolutionDuration * (interactionScales[resolution - 1] / scale) ** 2 < interactionGpuBudget * .85) {
          if (++underBudget >= 90) {
            resolution--;
            underBudget = 0;
          }
        } else underBudget = 0;
      }
      resolutionDuration = 0;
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
      const activeQuery: FrameQuery | undefined = handle && timer ? { scene: handle, level, resolution, adaptiveResolution, pendingFrames: 0, frameTime: time } : undefined;
      if (activeQuery && timer) {
        query = activeQuery;
        gl.beginQuery(timer.TIME_ELAPSED_EXT, activeQuery.scene);
      }
      const started = performance.now();
      return {
        detail: detailLevels[level],
        renderScale: adaptiveResolution ? interactionScales[resolution] : 1,
        beginPost() {
          if (!profile || !activeQuery || !timer || gl.isContextLost()) return;
          const post = gl.createQuery();
          if (!post) return;
          activeQuery.post = post;
          gl.endQuery(timer.TIME_ELAPSED_EXT);
          gl.beginQuery(timer.TIME_ELAPSED_EXT, post);
        },
        end(reusedCapture = false) {
          if (activeQuery && timer && !gl.isContextLost()) {
            if (reusedCapture) activeQuery.adaptiveResolution = false;
            gl.endQuery(timer.TIME_ELAPSED_EXT);
          }
          previousWork = performance.now() - started;
        },
      };
    },
    reset(contextLost = false, reduceDetail = false) {
      if (!contextLost) releaseQuery();
      query = completed = undefined;
      pendingDuration = resolutionDuration = 0;
      underBudget = 0;
      if (reduceDetail) resolution = interactionScales.length - 1;
      previousTime = undefined;
      previousWork = 0;
      slow = fast = 0;
      if (reduceDetail) level = detailLevels.length - 1;
      timer = contextLost ? null : gl.getExtension('EXT_disjoint_timer_query_webgl2');
    },
  };
}
