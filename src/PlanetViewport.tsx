import { useEffect, useRef, useState, type RefObject } from 'react';
import { maxZoom, minZoom, planets, type Planet } from './planets';
import { thumbnails } from './thumbnails';
import type { mountViewport, ObservationView, SkyMarker } from './viewport-controls';

export function PlanetViewport({ selection, canvas, onSelectPlanet, onObservePlanet }: {
  selection: { planet: Planet };
  canvas: RefObject<HTMLCanvasElement | null>;
  onSelectPlanet: (planet: Planet) => void;
  onObservePlanet: (planet: Planet) => void;
}) {
  const input = useRef<HTMLDivElement>(null);
  const tracks = useRef<HTMLCanvasElement>(null);
  const viewport = useRef<ReturnType<typeof mountViewport>>(null);
  const [zoom, setZoom] = useState(1);
  const [available, setAvailable] = useState(true);
  const [mounted, setMounted] = useState(false);
  const [mapSelection, setMapSelection] = useState<typeof selection | null>(null);
  const [shown, setShown] = useState<ObservationView>({ planet: selection.planet, overview: false });
  const [flight, setFlight] = useState<ObservationView | null>(null);
  const [markers, setMarkers] = useState<SkyMarker[]>([]);
  const [playing, setPlaying] = useState(() => !window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const controlsEnabled = mounted && available;
  const requestMap = mapSelection === selection;
  const mapVisible = shown.overview && controlsEnabled;
  const orbitEnabled = controlsEnabled && !mapVisible && !flight;
  const planet = controlsEnabled ? shown.planet : selection.planet;
  const subtitle = flight && controlsEnabled
    ? `${flight.overview ? '궤도 지도' : flight.planet.name} · 비행 중`
    : mapVisible ? '궤도 지도' : planet.type;

  useEffect(() => {
    const target = canvas.current!;
    const listeners = new AbortController();
    const { signal } = listeners;
    const onContextLost = (event: Event) => {
      event.preventDefault();
      setAvailable(false);
    };
    const onContextRestored = () => setAvailable(true);
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    motion.addEventListener('change', event => {
      if (event.matches) setPlaying(false);
    }, { signal });

    target.addEventListener('webglcontextlost', onContextLost, { signal });
    target.addEventListener('webglcontextrestored', onContextRestored, { signal });
    void import('./viewport-controls').then(({ mountViewport }) => {
      if (signal.aborted) return;
      viewport.current = mountViewport(target, input.current!, tracks.current!, setZoom, setMarkers, setShown, setFlight);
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
    if (mounted) viewport.current?.requestView(selection.planet, requestMap);
  }, [mounted, selection, requestMap]);

  useEffect(() => {
    onObservePlanet(planet);
  }, [onObservePlanet, planet]);

  useEffect(() => {
    if (mounted) viewport.current?.setPlaying(playing);
  }, [mounted, playing]);

  return (
    <section className="viewer" aria-labelledby="viewer-title">
      <div className="viewer-heading">
        <div className="view-caption" key={mapVisible ? 'system' : planet.id}>
          <div className="planet-code" id="planet-code">{mapVisible ? 'ORI' : planet.code}</div>
          <h1 id="viewer-title">{mapVisible ? '오리온 항성계' : planet.name}</h1>
          <p id="viewer-subtitle" aria-live="polite">{subtitle}</p>
        </div>
      </div>
      <div className="stage" id="planet-view">
        <canvas ref={tracks} className="orbit-tracks" aria-hidden="true" hidden={!mapVisible || Boolean(flight)} />
        <div ref={input} className="planet-input" tabIndex={orbitEnabled ? 0 : -1} role="img"
          aria-label={`${planet.name} 행성 지형`} aria-describedby="viewer-help" hidden={!orbitEnabled} />
        {controlsEnabled && (
          <div className="sky-markers">
            {markers.map(({ id, name, x, y, distanceAu }) => {
              const entry = planets.find(candidate => candidate.id === id);
              const left = x > .84 || (x > .16 && (mapVisible ? entry && planets.indexOf(entry) % 2 === 0 : x > .5));
              const destination = flight?.overview === false && flight.planet.id === id;
              return (
                <div key={id} className={`sky-marker${left ? ' marker-left' : ''}${id === planet.id ? ' marker-selected' : ''}${destination ? ' marker-destination' : ''}`}
                  style={{ left: `${x * 100}%`, top: `${y * 100}%` }}>
                  {entry ? (
                    <button type="button" className="marker-label" aria-label={`${name} 관측`}
                      title={`${name} · ${distanceAu.toFixed(2)} AU`} onClick={() => onSelectPlanet(entry)}>{name}</button>
                  ) : <span className="marker-label marker-star" title={`${distanceAu.toFixed(2)} AU`}>{name}</span>}
                </div>
              );
            })}
          </div>
        )}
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
          <button type="button" aria-label={playing ? '시간 일시정지' : '시간 재생'}
            title={playing ? '시간 일시정지' : '시간 재생 · 초당 30분'} disabled={!controlsEnabled}
            onClick={() => setPlaying(value => !value)}>
            <span key={String(playing)} className={playing ? 'pause-icon' : 'play-icon'} aria-hidden="true" />
          </button>
          <div className="orbit-control-slot" data-hidden={mapVisible} inert={mapVisible}>
            <div className="orbit-controls">
              <div className="zoom-controls">
                <button type="button" aria-label="축소" title="축소" disabled={!orbitEnabled || zoom <= minZoom}
                  onClick={() => viewport.current?.adjustZoom(-.1)}>−</button>
                <output id="zoom-value" aria-label="확대 비율">{Math.round(zoom * 100)}%</output>
                <button type="button" aria-label="확대" title="확대" disabled={!orbitEnabled || zoom >= maxZoom}
                  onClick={() => viewport.current?.adjustZoom(.1)}>+</button>
              </div>
              <button type="button" className="icon-button" aria-label="시점 초기화" title="시점 초기화"
                disabled={!orbitEnabled} onClick={() => viewport.current?.reset()}>
                <span className="reset-icon" aria-hidden="true" />
              </button>
            </div>
          </div>
          <button type="button" className="system-toggle" aria-pressed={requestMap && controlsEnabled} aria-controls="planet-view" disabled={!controlsEnabled}
            onClick={() => setMapSelection(value => value === selection ? null : selection)}>항성계</button>
        </div>
      </div>
    </section>
  );
}
