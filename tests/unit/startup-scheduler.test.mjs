import assert from 'node:assert/strict';
import test from 'node:test';
import { createStartupStep, prepareShaderJobs, waitForStartupGpu } from '../../src/startup-scheduler.ts';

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
    SYNC_GPU_COMMANDS_COMPLETE: 1, TIMEOUT_EXPIRED: 2, CONDITION_SATISFIED: 3, ALREADY_SIGNALED: 4,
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
  assert.equal(await waitForStartupGpu(gl, () => true, async () => { order.push('paint'); }), true);
  assert.deepEqual(order, ['flush', 'paint', 'poll', 'paint', 'poll', 'delete']);
  order.length = 0;
  let current = true;
  assert.equal(await waitForStartupGpu(gl, () => current, async () => { current = false; }), false);
  assert.deepEqual(order, ['flush', 'delete']);
});

test('a missing or failed GPU fence is not a completed frame', async () => {
  const gl = { SYNC_GPU_COMMANDS_COMPLETE: 1, fenceSync: () => null };
  assert.equal(await waitForStartupGpu(gl, () => true, async () => {}), false);
  const failing = { ...gl, fenceSync: () => ({}), flush() {}, clientWaitSync: () => 5,
    TIMEOUT_EXPIRED: 2, CONDITION_SATISFIED: 3, ALREADY_SIGNALED: 4,
    isContextLost: () => false, deleteSync() {} };
  assert.equal(await waitForStartupGpu(failing, () => true, async () => {}), false);
});

test('shader progress waits for each job, counts cached jobs and names failures', async () => {
  const progress = [];
  const report = (...values) => progress.push(values);
  const step = compile => compile();
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const jobs = [
    { name: 'HDR', compile: () => pending },
    { name: '표면', compile: async () => {} },
  ];
  const compilation = prepareShaderJobs(jobs, step, report);
  assert.deepEqual(progress, [[0, 2, 'HDR']]);
  release();
  await compilation;
  assert.deepEqual(progress, [[0, 2, 'HDR'], [1, 2, '표면'], [2, 2, '']]);
  jobs[1].compile = async () => { throw Error('link failure'); };
  progress.length = 0;
  await assert.rejects(prepareShaderJobs(jobs, step, report), /2\/2.*표면.*\n.*link failure/);
  assert.deepEqual(progress.at(-1), [1, 2, '표면']);
});
