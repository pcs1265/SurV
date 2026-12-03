const maxPending = 16;
const cadenceWindow = 2000;

export function createFrameCompletion(gl: WebGL2RenderingContext) {
  const pending: { sync: WebGLSync; submittedAt: number }[] = [];
  const completions: { at: number; count: number }[] = [];
  let pollFrame = 0;
  let available = true;
  let skipped = 0;
  let latency: number | undefined;
  let completedAt: number | undefined;

  function prune(now: number) {
    while (completions[0] && now - completions[0].at > cadenceWindow) completions.shift();
  }

  function reset(contextLost = gl.isContextLost()) {
    cancelAnimationFrame(pollFrame);
    pollFrame = 0;
    if (!contextLost) for (const frame of pending) gl.deleteSync(frame.sync);
    pending.length = completions.length = 0;
    latency = completedAt = undefined;
    skipped = 0;
    available = true;
  }

  function poll() {
    pollFrame = 0;
    if (gl.isContextLost()) {
      reset(true);
      return;
    }

    let count = 0;
    let lastSubmission: number | undefined;
    while (pending[0]) {
      const frame = pending[0];
      const state = gl.clientWaitSync(frame.sync, 0, 0);
      if (state === gl.TIMEOUT_EXPIRED) break;
      if (state === gl.WAIT_FAILED) {
        reset();
        available = false;
        return;
      }
      gl.deleteSync(frame.sync);
      pending.shift();
      lastSubmission = frame.submittedAt;
      count++;
    }

    const now = performance.now();
    if (lastSubmission !== undefined) {
      completedAt = now;
      latency = now - lastSubmission;
      completions.push({ at: now, count });
    }
    prune(now);
    if (pending.length) pollFrame = requestAnimationFrame(poll);
  }

  return {
    submit() {
      if (!available) return;
      if (pending.length === maxPending) {
        skipped++;
        return;
      }
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      if (!sync) {
        reset();
        available = false;
        return;
      }
      pending.push({ sync, submittedAt: performance.now() });
      // Submit the fence even if rendering stops on this frame.
      gl.flush();
      if (!pollFrame) pollFrame = requestAnimationFrame(poll);
    },
    snapshot() {
      const now = performance.now();
      prune(now);
      const [first, ...later] = completions;
      const last = later.at(-1);
      const interval = first && last ? last.at - first.at : 0;
      const fps = interval >= 250 ? later.reduce((count, event) => count + event.count, 0) * 1000 / interval : undefined;
      return { available, fps, latency, completedAt, pending: pending.length, skipped };
    },
    reset,
  };
}
