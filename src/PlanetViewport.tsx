import { useEffect, useRef, useState, type RefObject } from 'react';
import { maxZoom, minZoom, type Planet } from './planets';
import { thumbnails } from './thumbnails';
import type { mountViewport } from './viewport-controls';

export function PlanetViewport({ selection, modalOpen, canvas }: {
  selection: { planet: Planet };
  modalOpen: boolean;
  canvas: RefObject<HTMLCanvasElement | null>;
}) {
  const { planet } = selection;
  const input = useRef<HTMLDivElement>(null);
  const viewport = useRef<ReturnType<typeof mountViewport>>(null);
  const [autoSpin, setAutoSpin] = useState(() => !matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [zoom, setZoom] = useState(1);
  const [available, setAvailable] = useState(true);
  const [mounted, setMounted] = useState(false);
  const controlsEnabled = mounted && available;

  useEffect(() => {
    const target = canvas.current!;
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    const listeners = new AbortController();
    const { signal } = listeners;
    const onMotionChange = (event: MediaQueryListEvent) => setAutoSpin(!event.matches);
    const onContextLost = (event: Event) => {
      event.preventDefault();
      setAvailable(false);
    };
    const onContextRestored = () => setAvailable(true);

    media.addEventListener('change', onMotionChange, { signal });
    target.addEventListener('webglcontextlost', onContextLost, { signal });
    target.addEventListener('webglcontextrestored', onContextRestored, { signal });
    void import('./viewport-controls').then(({ mountViewport }) => {
      if (signal.aborted) return;
      viewport.current = mountViewport(target, input.current!, setZoom);
      setMounted(true);
    }).catch(error => {
      if (signal.aborted) return;
      console.warn('Planet renderer is unavailable', error);
      setAvailable(false);
    });
    return () => {
      listeners.abort();
      viewport.current?.dispose();
      viewport.current = null;
    };
  }, [canvas]);

  useEffect(() => {
    if (mounted) viewport.current?.setPlanet(selection.planet);
  }, [mounted, selection]);

  useEffect(() => {
    if (mounted) viewport.current?.setMotion(autoSpin, modalOpen || !available);
  }, [mounted, autoSpin, modalOpen, available]);

  return (
    <section className="viewer" aria-labelledby="viewer-title">
      <div className="viewer-heading">
        <div className="planet-code" id="planet-code">{planet.code}</div>
        <h1 id="viewer-title">{planet.name}</h1>
        <p id="viewer-subtitle">{planet.type}</p>
      </div>
      <div className="stage" id="planet-view">
        <div ref={input} className="planet-input" tabIndex={controlsEnabled ? 0 : -1} role="img"
          aria-label={`${planet.name} 행성 지형`} aria-describedby="viewer-help" hidden={!controlsEnabled} />
        {!controlsEnabled && (
          <div className="planet-fallback">
            <img src={thumbnails[planet.id]} alt={`${planet.name} 행성`} />
            {!available && <p role="status">이 브라우저에서 3D 관측을 사용할 수 없습니다.</p>}
          </div>
        )}
      </div>
      <div className="viewer-footer">
        <p id="viewer-help" className="visually-hidden">드래그나 방향키로 행성 주위를 둘러보고, 두 손가락을 벌리거나 스크롤해 확대합니다.</p>
        <div className="controls" role="group" aria-label="관측 화면 조작">
          <button type="button" className="icon-button" aria-label="자동 회전" aria-pressed={autoSpin}
            title="자동 회전" disabled={!controlsEnabled} onClick={() => setAutoSpin(value => !value)}>
            <span aria-hidden="true">↻</span>
          </button>
          <div className="zoom-controls">
            <button type="button" aria-label="축소" title="축소" disabled={!controlsEnabled || zoom <= minZoom}
              onClick={() => viewport.current?.adjustZoom(-.1)}>−</button>
            <output id="zoom-value" aria-label="확대 비율">{Math.round(zoom * 100)}%</output>
            <button type="button" aria-label="확대" title="확대" disabled={!controlsEnabled || zoom >= maxZoom}
              onClick={() => viewport.current?.adjustZoom(.1)}>+</button>
          </div>
          <button type="button" className="icon-button" aria-label="시점 초기화" title="시점 초기화"
            disabled={!controlsEnabled} onClick={() => viewport.current?.reset()}>
            <span className="reset-icon" aria-hidden="true" />
          </button>
        </div>
      </div>
    </section>
  );
}
