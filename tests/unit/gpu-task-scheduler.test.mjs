import test from 'node:test';
import assert from 'node:assert/strict';
import { createGpuTaskScheduler } from '../../src/gpu-task-scheduler.ts';

function fakeGl() {
  let id = 0;
  return {
    SYNC_GPU_COMMANDS_COMPLETE: 1, TIMEOUT_EXPIRED: 2, WAIT_FAILED: 3, ALREADY_SIGNALED: 4,
    status: 2, lost: false, deleted: [], flushes: 0,
    isContextLost() { return this.lost; },
    fenceSync() { return { id: ++id }; },
    clientWaitSync(_fence, flags, timeout) { assert.equal(flags, 0); assert.equal(timeout, 0); return this.status; },
    deleteSync(fence) { this.deleted.push(fence.id); },
    flush() { this.flushes++; },
  };
}
const task = (key, priority, output) => ({ key, priority, run: () => output.push(key) });

test('priority, deduplication and GPU fence bound dispatch to one unfinished operation', () => {
  const gl = fakeGl(), scheduler = createGpuTaskScheduler(gl), output = [];
  scheduler.reconcile([task('star', 3, output), task('horizon', 2, output), task('upload', 1, output)]);
  assert.equal(scheduler.dispatch(false), false);
  assert.equal(scheduler.dispatch(true), true);
  assert.deepEqual(output, ['upload']);
  scheduler.reconcile([task('star', 3, output), task('horizon', 2, output), task('horizon', 2, output)]);
  assert.equal(scheduler.pending, 2);
  assert.equal(scheduler.dispatch(true), false);
  gl.status = gl.ALREADY_SIGNALED;
  assert.equal(scheduler.dispatch(true), true);
  assert.deepEqual(output, ['upload', 'horizon']);
  assert.equal(gl.flushes, 2);
  assert.deepEqual(gl.deleted, [1]);
  scheduler.reset();
  assert.deepEqual(gl.deleted, [1, 2]);
});

test('destination cancellation removes queued work but keeps already submitted fence', () => {
  const gl = fakeGl(), scheduler = createGpuTaskScheduler(gl), output = [];
  const generation = scheduler.generation;
  scheduler.reconcile([task('old', 0, output), task('stale', 1, output)]);
  scheduler.dispatch(true);
  scheduler.cancel();
  scheduler.reconcile([task('late', 0, output)], generation);
  assert.equal(scheduler.pending, 0);
  scheduler.reconcile([task('new', 0, output)]);
  assert.equal(scheduler.dispatch(true), false);
  gl.status = gl.ALREADY_SIGNALED;
  assert.equal(scheduler.dispatch(true), true);
  assert.deepEqual(output, ['old', 'new']);
  gl.lost = true;
  assert.equal(scheduler.dispatch(true), false);
  scheduler.reset();
  assert.deepEqual(gl.deleted, [1]);
});

test('reconciliation removes invisible tasks and updates closures', () => {
  const gl = fakeGl(), scheduler = createGpuTaskScheduler(gl), output = [];
  scheduler.reconcile([task('invisible', 0, output), task('current', 2, output)]);
  scheduler.reconcile([{ key:'current', priority: 1, run: () => output.push('updated') }]);
  scheduler.dispatch(true);
  assert.deepEqual(output, ['updated']);
});
