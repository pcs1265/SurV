import assert from 'node:assert/strict';
import test from 'node:test';
import { createStartupStep, waitForStartupGpu } from '../../src/startup-scheduler.ts';

test('startup steps yield before work and preserve its result', async () => {
  const order = [];
  const step = createStartupStep(async () => { order.push('paint'); }, () => true);
  assert.equal(await step(() => { order.push('work'); return 42; }), 42);
  await step(async () => { order.push('next'); });
  assert.deepEqual(order, ['paint', 'work', 'paint', 'next']);
});

test('stale startup cannot submit work after a paint or continue after async work', async () => {
  let current = true;
  let calls = 0;
  const stalePaint = createStartupStep(async () => { current = false; }, () => current);
  await assert.rejects(stalePaint(() => { calls++; }), /cancelled/);
  assert.equal(calls, 0);
  current = true;
  const staleWork = createStartupStep(async () => {}, () => current);
  await assert.rejects(staleWork(async () => { current = false; }), /cancelled/);
  await assert.rejects(staleWork(() => { calls++; }), /cancelled/);
  assert.equal(calls, 0);
});

test('GPU preparation polls without blocking and deletes its fence', async () => {
  const order = [];
  const fence = {};
  let polls = 0;
  const gl = {
    SYNC_GPU_COMMANDS_COMPLETE: 1, TIMEOUT_EXPIRED: 2,
    fenceSync: () => fence,
    flush: () => order.push('flush'),
    clientWaitSync(sync, flags, timeout) {
      assert.equal(sync, fence);
      assert.equal(flags, 0);
      assert.equal(timeout, 0);
      order.push('poll');
      return ++polls === 1 ? 2 : 3;
    },
    isContextLost: () => false,
    deleteSync: sync => { assert.equal(sync, fence); order.push('delete'); },
  };
  await waitForStartupGpu(gl, () => true, async () => { order.push('paint'); });
  assert.deepEqual(order, ['flush', 'paint', 'poll', 'paint', 'poll', 'delete']);
  order.length = 0;
  let current = true;
  await waitForStartupGpu(gl, () => current, async () => { current = false; });
  assert.deepEqual(order, ['flush', 'delete']);
});
