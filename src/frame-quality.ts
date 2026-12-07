interface FrameQuery {
  scene: WebGLQuery;
  post?: WebGLQuery;
  frameTime: number;
}

export function createFrameProfiler(gl: WebGL2RenderingContext) {
  let timer = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  let query: FrameQuery | undefined;
  let completed: { total: number; scene?: number; post?: number; frameTime: number } | undefined;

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
        total: duration + (post ?? 0), scene: post === undefined ? undefined : duration,
        post, frameTime: query.frameTime,
      };
    }
    releaseQuery();
  }

  return {
    getGpuTiming() {
      if (!gl.isContextLost()) pollQuery();
      return { supported: Boolean(timer), timing: completed };
    },
    begin(time: number) {
      pollQuery();
      const handle = timer && !query ? gl.createQuery() : null;
      const activeQuery: FrameQuery | undefined = handle ? { scene: handle, frameTime: time } : undefined;
      if (activeQuery && timer) {
        query = activeQuery;
        gl.beginQuery(timer.TIME_ELAPSED_EXT, activeQuery.scene);
      }
      return {
        beginPost() {
          if (!activeQuery || !timer || gl.isContextLost()) return;
          const post = gl.createQuery();
          if (!post) return;
          activeQuery.post = post;
          gl.endQuery(timer.TIME_ELAPSED_EXT);
          gl.beginQuery(timer.TIME_ELAPSED_EXT, post);
        },
        end() {
          if (activeQuery && timer && !gl.isContextLost()) gl.endQuery(timer.TIME_ELAPSED_EXT);
        },
      };
    },
    reset(contextLost = false) {
      if (!contextLost) releaseQuery();
      query = completed = undefined;
      timer = contextLost ? null : gl.getExtension('EXT_disjoint_timer_query_webgl2');
    },
  };
}
