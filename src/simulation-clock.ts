export const rates = [1, 60, 3600, 86400, 604800] as const;
export type Rate = typeof rates[number];
type Playback = { playing: boolean; rate: Rate };
type SavedClock = Playback & { hours: number };

export function restoreClock(raw: string | null, reducedMotion: boolean): SavedClock {
  if (raw) {
    try {
      const value = JSON.parse(raw);
      if (Number.isFinite(value?.hours) && value.hours >= 0 && value.hours < Number.MAX_SAFE_INTEGER / 3600
        && rates.includes(value.rate) && typeof value.playing === 'boolean') {
        return { hours: value.hours, rate: value.rate, playing: value.playing && !reducedMotion };
      }
    } catch { /* Ignore incomplete saves. */ }
  }
  return { hours: 0, rate: 1, playing: !reducedMotion };
}

// Anchor each constant-rate segment once. Drawing or skipping frames never advances the clock.
export function createSimulationClock(initial: SavedClock, now = () => performance.now()) {
  let anchor = now();
  let hours = initial.hours;
  let suspended = true;
  let playback: Playback = { playing: initial.playing, rate: initial.rate };
  const listeners = new Set<() => void>();

  function sample(timestamp: number) {
    if (suspended || !playback.playing) return hours;
    return hours + Math.max(0, timestamp - anchor) * playback.rate / 3_600_000;
  }

  function change(next: Playback, hidden: boolean) {
    if (next.rate === playback.rate && next.playing === playback.playing && hidden === suspended) return;
    const timestamp = now();
    hours = sample(timestamp);
    anchor = timestamp;
    suspended = hidden;
    playback = next;
    listeners.forEach(listener => listener());
  }

  return {
    hours: () => sample(now()),
    playback: () => playback,
    setPlaying: (playing: boolean) => change({ ...playback, playing }, suspended),
    setRate(rate: number) {
      const valid = rates.find(value => value === rate);
      if (valid) change({ ...playback, rate: valid }, suspended);
    },
    suspend: (hidden: boolean) => change(playback, hidden),
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

export type SimulationClock = ReturnType<typeof createSimulationClock>;

export function formatElapsed(hours: number) {
  const seconds = Math.floor(hours * 3600);
  const time = [Math.floor(seconds / 3600) % 24, Math.floor(seconds / 60) % 60, seconds % 60];
  return `D+${Math.floor(seconds / 86400)} ${time.map(n => String(n).padStart(2, '0')).join(':')}`;
}
