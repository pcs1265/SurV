import { useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { maxZoom, minZoom } from './planets';
import { mapMaxZoom, mapMinZoom } from './map-motion';
import type { StarSystem } from './galaxy';
import { systemHref } from './navigation';
import { PlanetPreview } from './PlanetPreview';
import { MapGestureHelp } from './MapGestureHelp';
import type { mountViewport, ObservationView, SkyMarker } from './viewport-controls';

export function PlanetViewport({ system, view, canvas, active, onSelectBody }: {
  system: StarSystem;
  view: ObservationView;
  canvas: RefObject<HTMLCanvasElement | null>;
  onSelectBody: (id: string) => void;
  active: boolean;
}) {
  const { star, planets } = system;
  const input = useRef<HTMLDivElement>(null);
  const dock = useRef<HTMLElement>(null);
  const viewport = useRef<ReturnType<typeof mountViewport>>(null);
  const [zoom, setZoom] = useState(1);
  const [available, setAvailable] = useState(true);
  const [mounted, setMounted] = useState(false);
  const [shown, setShown] = useState(view);
  const [flight, setFlight] = useState<ObservationView | null>(null);
  const [markers, setMarkers] = useState<SkyMarker[]>([]);
  const [playing, setPlaying] = useState(() => !window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const controlsEnabled = mounted && available;
  const mapVisible = shown.kind === 'map' && controlsEnabled;
  const orbitEnabled = controlsEnabled && !flight;
  const mapControls = view.kind === 'map';
  const lowerZoom = mapControls ? mapMinZoom : minZoom;
  const upperZoom = mapControls ? mapMaxZoom : maxZoom;
  const body = view.kind === 'planet' ? view.planet : star;
  const shownBody = shown.kind === 'planet' ? shown.planet : star;
  const subtitle = flight && controlsEnabled ? '비행 중' : view.kind === 'map' ? '' : body.type;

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
      viewport.current = mountViewport(target, input.current!, system, setZoom, setMarkers, setShown, setFlight);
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
  }, [canvas, system]);

  useEffect(() => {
    if (mounted) viewport.current?.requestView(view);
  }, [mounted, view]);

  useEffect(() => {
    if (mounted) viewport.current?.setActive(active);
  }, [mounted, active]);

  useEffect(() => {
    if (mounted) viewport.current?.setPlaying(playing);
  }, [mounted, playing]);

  useEffect(() => {
    if (active) dock.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active, view]);

  return (
    <section className="viewer" aria-labelledby="viewer-title">
      <div className="viewer-heading">
        <div className="view-caption">
          <div className={`viewer-kicker ${view.kind === 'planet' ? 'planet-code' : 'eyebrow'}`}>
            {view.kind === 'planet' ? view.planet.code : view.kind === 'star' ? '중심 항성' : system.architecture}
          </div>
          <h1 id="viewer-title" data-page-heading tabIndex={-1}>{view.kind === 'map' ? '궤도 지도' : body.name}</h1>
          <p aria-live="polite">{subtitle}</p>
        </div>
        {view.kind === 'planet' && <a className="details-link" href={systemHref(system, `planet/${view.planet.id}/details`)}>행성 정보</a>}
        {view.kind === 'star' && <a className="details-link" href={systemHref(system, 'star')}>항성 정보</a>}
      </div>
      <div className="stage" id="planet-view">
        <div ref={input} className="planet-input" tabIndex={orbitEnabled ? 0 : -1} role="img"
          aria-label={mapVisible ? '3D 궤도 지도' : `${shownBody.name} ${shown.kind === 'star' ? '광구' : '행성 지형'}`} aria-describedby="viewer-help" hidden={!orbitEnabled} />
        {controlsEnabled && (
          <div className="sky-markers">
            {markers.map(({ id, name, x, y, distanceAu, selected, opacity, pointOpacity }) => {
              const entry = planets.find(candidate => candidate.id === id);
              const left = entry && planets.indexOf(entry) % 2 === 0;
              const destination = flight?.kind === 'planet' ? flight.planet.id === id
                : flight?.kind === 'star' && id === star.id;
              return (
                <div key={id} className={`sky-marker${left ? ' marker-left' : ''}${selected ? ' marker-selected' : ''}${destination ? ' marker-destination' : ''}`}
                  style={{
                    left: `${x * 100}%`, top: `${y * 100}%`, opacity,
                    '--marker-x': `${x * 100}cqw`, '--point-opacity': pointOpacity,
                  } as CSSProperties}>
                  <span className="marker-dot" aria-hidden="true" onClick={() => onSelectBody(id)} />
                  <button type="button" className={entry ? 'marker-label' : 'marker-label marker-star'}
                    aria-label={`${name} 관측`} title={mapVisible && !entry ? name : `${name} · ${distanceAu.toFixed(2)} AU`}
                    onClick={() => onSelectBody(id)}>{name}</button>
                </div>
              );
            })}
          </div>
        )}
        {!controlsEnabled && (
          <div className="planet-fallback">
            {view.kind === 'map' ? (
              <ul className="fallback-list">
                <li><a href={systemHref(system, 'star/observe')}>{star.name}</a></li>
                {planets.map(entry => (
                  <li key={entry.id}><a href={systemHref(system, `planet/${entry.id}`)}>{entry.name}</a></li>
                ))}
              </ul>
            ) : view.kind === 'star' ? (
              <div className="star-preview" role="img" aria-label={`${star.name} 미리보기`} />
            ) : null}
            {!available ? (
              <p role="status">이 브라우저에서 3D 관측을 사용할 수 없습니다.</p>
            ) : view.kind === 'planet' && (
              <p role="status">3D 관측을 준비하는 중…</p>
            )}
          </div>
        )}
      </div>
      <div className="viewer-footer">
        <div className="viewer-tools">
          <div className="controls" role="group" aria-label="관측 화면 조작">
            <button type="button" aria-label={playing ? '시간 일시정지' : '시간 재생'}
              title={playing ? '시간 일시정지' : '시간 재생 · 초당 30분'} disabled={!controlsEnabled}
              onClick={() => setPlaying(value => !value)}>
              <span key={String(playing)} className={playing ? 'pause-icon' : 'play-icon'} aria-hidden="true" />
            </button>
            <button type="button" aria-label="축소" title="축소" disabled={!orbitEnabled || zoom <= lowerZoom}
              onClick={() => viewport.current?.adjustZoom(-.1)}>−</button>
            <button type="button" aria-label="확대" title="확대" disabled={!orbitEnabled || zoom >= upperZoom}
              onClick={() => viewport.current?.adjustZoom(.1)}>+</button>
            <button type="button" className="icon-button" aria-label="시점 초기화" title="시점 초기화"
              disabled={!orbitEnabled} onClick={() => viewport.current?.reset()}>
              <span className="reset-icon" aria-hidden="true" />
            </button>
          </div>
          <p id="viewer-help" className="viewer-help">
            {mapControls ? <MapGestureHelp /> : '드래그로 회전 · 스크롤 또는 두 손가락으로 확대'}
          </p>
        </div>
        <nav ref={dock} className="body-dock" aria-label="관측 대상">
          <a href={systemHref(system, 'star/observe')} aria-current={view.kind === 'star' ? 'page' : undefined}>
            <span className="star-icon" aria-hidden="true" />{star.name}
          </a>
          {planets.map(planet => (
            <a key={planet.id} href={systemHref(system, `planet/${planet.id}`)}
              aria-current={view.kind === 'planet' && view.planet === planet ? 'page' : undefined}>
              <PlanetPreview planet={planet} />{planet.name}
            </a>
          ))}
        </nav>
      </div>
    </section>
  );
}
