// A task is one bounded resource operation, not a complete scene render.
// Reconcile against current visibility before dispatch; never execute stale
// closures from a previous destination. One optional GPU operation in flight.
export interface GpuResourceTask {
  key: string;
  priority: number;
  run: () => void;
}

export function createGpuTaskScheduler(gl: WebGL2RenderingContext) {
  const pending = new Map<string, GpuResourceTask>();
  let fence: WebGLSync | null = null;
  let generation = 0;

  function poll() {
    if (gl.isContextLost()) { fence = null; pending.clear(); return false; }
    if (!fence) return true;
    const status = gl.clientWaitSync(fence, 0, 0);
    if (status === gl.TIMEOUT_EXPIRED) return false;
    gl.deleteSync(fence);
    fence = null;
    // The outer frame-completion tracker still bounds submissions if a
    // driver cannot provide a reliable optional-work fence.
    return status !== gl.WAIT_FAILED;
  }

  return {
    get generation() { return generation; },
    get pending() { return pending.size; },
    reconcile(tasks: readonly GpuResourceTask[], expected = generation) {
      if (expected !== generation) return;
      const keys = new Set(tasks.map(task => task.key));
      for (const key of pending.keys()) if (!keys.has(key)) pending.delete(key);
      for (const task of tasks) pending.set(task.key, task);
    },
    dispatch(allowed: boolean) {
      if (!poll() || !allowed || !pending.size) return false;
      let selected: GpuResourceTask | undefined;
      for (const task of pending.values()) {
        if (!selected || task.priority < selected.priority) selected = task;
      }
      if (!selected) return false;
      pending.delete(selected.key);
      selected.run();
      if (!gl.isContextLost()) {
        fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        if (fence) gl.flush();
      }
      return true;
    },
    cancel() {
      generation++;
      pending.clear();
      // Already submitted commands cannot be cancelled. Retain the fence
      // across destination changes so a new job cannot overtake old work.
    },
    reset() {
      generation++;
      pending.clear();
      if (fence && !gl.isContextLost()) gl.deleteSync(fence);
      fence = null;
    },
  };
}
