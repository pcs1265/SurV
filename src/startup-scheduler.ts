// Yield after a browser frame, not just to a microtask. The timer also
// allows boot to proceed in a background tab where rAF may be suspended.
export function nextStartupPaint(): Promise<void> {
  return new Promise(resolve => {
    let frame = 0;
    let timer = 0;
    const finish = () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      resolve();
    };
    frame = requestAnimationFrame(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(finish, 0);
    });
    timer = window.setTimeout(finish, 100);
  });
}

export function createStartupStep(paint: () => Promise<void>, isCurrent: () => boolean) {
  function check() {
    if (!isCurrent()) throw new Error('Startup preparation cancelled');
  }
  return async function step<T>(work: () => T | Promise<T>): Promise<T> {
    check();
    await paint();
    check();
    const result = await work();
    check();
    return result;
  };
}

// Do not queue the next expensive bake behind unfinished GPU work. Poll
// with a zero timeout, keeping the main thread and compositor responsive.
export async function waitForStartupGpu(gl: WebGL2RenderingContext, isCurrent: () => boolean,
  paint: () => Promise<void> = nextStartupPaint) {
  if (!isCurrent()) return false;
  const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  if (!fence) return false;
  try {
    gl.flush();
    while (isCurrent()) {
      await paint();
      if (!isCurrent()) return false;
      const status = gl.clientWaitSync(fence, 0, 0);
      if (status !== gl.TIMEOUT_EXPIRED) return status === gl.ALREADY_SIGNALED || status === gl.CONDITION_SATISFIED;
    }
    return false;
  } finally {
    if (!gl.isContextLost()) gl.deleteSync(fence);
  }
}

// Count scheduled passes, not driver programs. Keep a bounded number in
// flight so asynchronous driver compilation can overlap on every device.
export type ShaderJob = { name: string; compile: () => Promise<unknown> };

export async function prepareShaderJobs(jobs: readonly ShaderJob[],
  step: (compile: () => Promise<unknown>) => Promise<unknown>,
  progress: (completed: number, total: number, name: string) => void,
  concurrency = 2) {
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) throw new RangeError('Invalid shader concurrency');
  let next = 0;
  let completed = 0;
  let stopped = false;
  const active = new Map<number, ShaderJob>();
  async function worker() {
    while (!stopped && next < jobs.length) {
      const index = next++;
      const job = jobs[index];
      active.set(index, job);
      if (active.size === 1) progress(completed, jobs.length, job.name);
      try {
        // step yields and checks the context revision before submission.
        // A different worker may fail while this one is waiting for paint.
        await step(() => stopped ? Promise.resolve() : job.compile());
      } catch (error) {
        stopped = true;
        throw new Error(`셰이더 준비 실패 (${index+1}/${jobs.length}) — ${job.name}\n${String(error)}`, { cause: error });
      } finally {
        active.delete(index);
      }
      if (stopped) return;
      completed++;
      const oldest = active.values().next().value;
      if (oldest) progress(completed, jobs.length, oldest.name);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, () => worker()));
  progress(completed, jobs.length, '');
}
