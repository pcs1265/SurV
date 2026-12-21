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

const turn = () => new Promise(resolve => setImmediate(resolve));

test('all shader jobs submit before any completion and progress counts finished jobs', async () => {
  const starts = [], progress = [], releases = [];
  const jobs = Array.from({ length: 8 }, (_, i) => ({ name: String(i), compile: () => {
    starts.push(i);
    return new Promise(resolve => { releases[i] = resolve; });
  } }));
  const done = prepareShaderJobs(jobs, compile => compile(), (...values) => progress.push(values));
  assert.deepEqual(starts, jobs.map((_, i) => i));
  assert.deepEqual(progress, [[0, 8, '0']]);
  releases[7]();
  await turn();
  assert.deepEqual(progress.at(-1), [1, 8, '0']);
  for (let i = 0; i < 7; i++) releases[i]();
  await done;
  assert.deepEqual(progress.map(entry => entry[0]), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(progress.at(-1), [8, 8, '']);
});

test('shader failure names the failed job and stops submissions waiting for paint', async () => {
  let releasePaint;
  const paint = new Promise(resolve => { releasePaint = resolve; });
  let steps = 0;
  const starts = [], progress = [];
  const jobs = ['failure', 'waiting', 'later'].map(name => ({ name, compile: async () => {
    starts.push(name);
    if (name === 'failure') throw Error('link failure');
  } }));
  const done = prepareShaderJobs(jobs, async compile => {
    if (++steps > 1) await paint;
    return compile();
  }, (...values) => progress.push(values));
  await assert.rejects(done, /1\/3.*failure.*\n.*link failure/);
  releasePaint();
  await turn();
  assert.deepEqual(starts, ['failure']);
  assert.deepEqual(progress, [[0, 3, 'failure']]);
});

test('cancelled startup submits no shader jobs', async () => {
  let current = true;
  let calls = 0;
  const step = createStartupStep(async () => { current = false; }, () => current);
  const jobs = Array.from({ length: 4 }, () => ({ name: 'shader', compile: async () => { calls++; } }));
  await assert.rejects(prepareShaderJobs(jobs, step, () => {}), /cancelled/);
  assert.equal(calls, 0);
});

test('empty shader list completes and cached jobs count as completed', async () => {
  const progress = [];
  const report = (...values) => progress.push(values);
  await prepareShaderJobs([], compile => compile(), report);
  assert.deepEqual(progress, [[0, 0, '']]);
  progress.length = 0;
  await prepareShaderJobs([{ name: 'cached', compile: async () => {} }], compile => compile(), report);
  assert.deepEqual(progress, [[0, 1, 'cached'], [1, 1, '']]);
});
