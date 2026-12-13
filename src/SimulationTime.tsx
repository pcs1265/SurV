import { useEffect, useState, useSyncExternalStore } from 'react';
import { createSimulationClock, formatElapsed, rates, restoreClock, type SimulationClock } from './simulation-clock';

const storageKey = 'surv-clock-v1';
const motionQuery = '(prefers-reduced-motion: reduce)';

export function useSimulationClock() {
  const [clock] = useState(() => {
    let saved = null;
    try { saved = localStorage.getItem(storageKey); } catch { /* Storage may be disabled. */ }
    return createSimulationClock(restoreClock(saved, window.matchMedia(motionQuery).matches));
  });
  useEffect(() => {
    const motion = window.matchMedia(motionQuery);
    const reduce = () => { if (motion.matches) clock.setPlaying(false); };
    const save = () => {
      try {
        localStorage.setItem(storageKey, JSON.stringify({ ...clock.playback(), hours: clock.hours() }));
      } catch { /* Keep the session usable without persistent storage. */ }
    };
    const visibility = () => clock.suspend(document.hidden);
    const hide = () => clock.suspend(true);
    const unsubscribe = clock.subscribe(save);
    visibility();
    motion.addEventListener('change', reduce);
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', visibility);
    const timer = window.setInterval(() => {
      if (!document.hidden && clock.playback().playing) save();
    }, 10000);
    return () => {
      hide();
      unsubscribe();
      window.clearInterval(timer);
      motion.removeEventListener('change', reduce);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', visibility);
    };
  }, [clock]);
  return clock;
}

const steps = ['1초', '1분', '1시간', '1일', '1주'];

export function SimulationTime({ clock }: { clock: SimulationClock }) {
  const { playing, rate } = useSyncExternalStore(clock.subscribe, clock.playback);
  const [, refresh] = useState(0);
  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => refresh(n => n + 1), rate === 1 ? 500 : 125);
    return () => window.clearInterval(timer);
  }, [clock, playing, rate]);
  const label = playing ? '시간 일시정지' : '시간 재생';
  return (
    <div className="controls camera-controls simulation-time" role="group" aria-label="우주 시간">
      <button type="button" aria-label={label} title={label} onClick={() => clock.setPlaying(!playing)}>
        <span className={playing ? 'pause-icon' : 'play-icon'} aria-hidden="true" />
      </button>
      <span role="timer" title="시뮬레이션 경과 시간">{formatElapsed(clock.hours())}</span>
      <label className="time-rate">
        {rate.toLocaleString('ko-KR')}×
        <select aria-label="시간 배속" value={rate} onChange={event => clock.setRate(Number(event.target.value))}>
          {rates.map((value, index) => <option key={value} value={value}>
            {value.toLocaleString('ko-KR')}× · 1초에 {steps[index]}
          </option>)}
        </select>
      </label>
    </div>
  );
}
