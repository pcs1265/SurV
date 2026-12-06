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
  if (!isCurrent()) return;
  const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  if (!fence) return;
  try {
    gl.flush();
    while (isCurrent()) {
      await paint();
      if (!isCurrent()) return;
      if (gl.clientWaitSync(fence, 0, 0) !== gl.TIMEOUT_EXPIRED) return;
    }
  } finally {
    if (!gl.isContextLost()) gl.deleteSync(fence);
  }
}
