// Analytic camera paths can be sampled at arbitrary elapsed times.
// Only the presentation cadence changes when a GPU submission is skipped.
export function advanceFlightElapsed(elapsed: number, delta: number, duration: number) {
  return Math.min(duration, elapsed + (Number.isFinite(delta) ? Math.max(0,delta) : 0));
}
export function advanceScaleProgress(progress: number,end: 0|1,delta: number,duration: number) {
  const elapsed=advanceFlightElapsed(0,delta,duration);
  return end===1 ? Math.min(1,progress+elapsed/duration) : Math.max(0,progress-elapsed/duration);
}
