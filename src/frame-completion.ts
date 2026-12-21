const maxTrackedFrames = 16;
const maxObservationFrames = 2;
const highRefreshObservationFrames = 3;
const cadenceWindow = 2000;

export function createFrameCompletion(gl: WebGL2RenderingContext) {
  const pending: { sync: WebGLSync; submittedAt?: number }[] = [];
  const completions: { at: number; count: number }[] = [];
  let pollFrame = 0;
  let lastPollTime: number | undefined;
  let available = true;
  let skipped = 0;
  let deferred = 0;
  let latency: number | undefined;
  let completedAt: number | undefined;

  function prune(now: number) {
    while (completions[0] && now - completions[0].at > cadenceWindow) completions.shift();
  }

  function resetMetrics() {
    for (const frame of pending) frame.submittedAt = undefined;
    completions.length = 0;
    latency = completedAt = undefined;
    skipped = deferred = 0;
  }

  function reset(contextLost = gl.isContextLost()) {
    cancelAnimationFrame(pollFrame);
    pollFrame = 0;
    lastPollTime = undefined;
    if (!contextLost) for (const frame of pending) gl.deleteSync(frame.sync);
    pending.length = 0;
    resetMetrics();
    available = true;
  }

  function poll(time: number) {
    pollFrame = 0;
    lastPollTime = time;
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
      if (frame.submittedAt !== undefined) {
        lastSubmission = frame.submittedAt;
        count++;
      }
    }

    if (lastSubmission !== undefined) {
      const now = performance.now();
      completedAt = now;
      latency = now - lastSubmission;
      completions.push({ at: now, count });
      prune(now);
    }
    if (pending.length) pollFrame = requestAnimationFrame(poll);
  }

  return {
    canSubmitObservation(time: number, highRefresh = false) {
      const frameLimit = highRefresh ? highRefreshObservationFrames : maxObservationFrames;
      if (pending.length < frameLimit) return true;
      if (time !== lastPollTime) {
        cancelAnimationFrame(pollFrame);
        poll(time);
      }
      if (pending.length < frameLimit) return true;
      deferred++;
      return false;
    },
    canScheduleBackgroundWork(time: number) {
      // At high refresh the extra queue slot is for a visible frame, not
      // an additional expensive bake. Poll fences without blocking.
      if (pending.length >= maxObservationFrames && time !== lastPollTime) {
        cancelAnimationFrame(pollFrame);
        poll(time);
      }
      return pending.length < maxObservationFrames;
    },
    submit(profile: boolean) {
      if (!available) return;
      if (pending.length >= maxTrackedFrames) {
        skipped++;
        return;
      }
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      if (!sync) {
        reset();
        available = false;
        return;
      }
      pending.push({ sync, submittedAt: profile ? performance.now() : undefined });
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
      return { available, fps, latency, completedAt, pending: pending.length, skipped, deferred };
    },
    resetMetrics,
    reset,
  };
}
