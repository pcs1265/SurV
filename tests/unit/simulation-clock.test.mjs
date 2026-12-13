import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSimulationClock, formatElapsed, rates, restoreClock } from '../../src/simulation-clock.ts';

function setup() {
  let timestamp = 0;
  const clock = createSimulationClock(restoreClock(null, false), () => timestamp);
  clock.suspend(false);
  return { clock, advance(ms) { timestamp += ms; } };
}

test('each rate advances by wall time even without rendered frames', () => {
  for (const rate of rates) {
    const { clock, advance } = setup();
    clock.setRate(rate);
    advance(1000);
    assert.equal(clock.hours(), rate / 3600);
    assert.equal(clock.hours(), rate / 3600);
    advance(59000);
    assert.equal(clock.hours(), rate / 60);
  }
});

test('rate changes settle the previous segment, including partial frames', () => {
  const { clock, advance } = setup();
  clock.setRate(3600);
  advance(125);
  clock.setRate(86400);
  advance(1000);
  clock.setPlaying(false);
  advance(5000);
  clock.setRate(604800);
  assert.equal(clock.hours(), 24.125);
  clock.setPlaying(true);
  advance(1000);
  assert.equal(clock.hours(), 192.125);
});

test('hidden intervals and time spent offline never accumulate', () => {
  const { clock, advance } = setup();
  clock.setRate(604800);
  advance(500);
  clock.suspend(true);
  advance(1e8);
  clock.suspend(true);
  assert.equal(clock.hours(), 84);
  clock.suspend(false);
  advance(500);
  const raw = JSON.stringify({ hours: clock.hours(), ...clock.playback() });
  const restored = createSimulationClock(restoreClock(raw, false), () => 1e9);
  assert.equal(restored.hours(), 168);
  assert.deepEqual(restored.playback(), { rate: 604800, playing: true });
  assert.deepEqual(restoreClock(raw, true), { hours: 168, rate: 604800, playing: false });
});

test('invalid saves and unsupported rates are ignored', () => {
  for (const raw of ['{', 'null', '{}', ...[{hours:-1},{hours:1e99},{playing:1},{rate:20}]
    .map(overrides => JSON.stringify({hours:42, rate:60, playing:true, ...overrides}))]) {
    assert.deepEqual(restoreClock(raw, true), { hours: 0, playing: false, rate: 1 });
  }
  const { clock } = setup();
  let updates = 0;
  const stop = clock.subscribe(() => updates++);
  for (const rate of [0, -1, Infinity, NaN, 2, 1]) clock.setRate(rate);
  assert.equal(updates, 0);
  clock.setPlaying(false);
  stop();
  clock.setRate(60);
  assert.equal(updates, 1);
});

test('elapsed days do not wrap at calendar boundaries', () => {
  assert.equal(formatElapsed(23 + 3599 / 3600), 'D+0 23:59:59');
  assert.equal(formatElapsed(24), 'D+1 00:00:00');
  assert.equal(formatElapsed(24 * 366 + 1.5), 'D+366 01:30:00');
});
