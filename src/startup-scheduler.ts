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

// Count scheduled passes, not driver programs. A pass may reuse a cached
// program or compile a group. Advance only after the entire pass resolves.
export type ShaderJob = { name: string; compile: () => Promise<unknown> };

export async function prepareShaderJobs(jobs: readonly ShaderJob[],
  step: (compile: () => Promise<unknown>) => Promise<unknown>,
  progress: (completed: number, total: number, name: string) => void) {
  for (const [index, job] of jobs.entries()) {
    progress(index, jobs.length, job.name);
    try {
      await step(job.compile);
    } catch (error) {
      throw new Error(`셰이더 준비 실패 (${index+1}/${jobs.length}) — ${job.name}\n${String(error)}`, { cause: error });
    }
  }
  progress(jobs.length, jobs.length, '');
}
