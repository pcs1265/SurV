import { useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { maxZoom, minZoom } from './planets';
import { mapMaxZoom, mapMinZoom } from './map-motion';
import type { StarSystem } from './galaxy';
import { centralHref, systemHref } from './navigation';
import { OrbitMapPreview } from './OrbitMapPreview';
import { PlanetPreview } from './PlanetPreview';
import { planetFallbackSize } from './planet-preview-source';
import { BlackHolePreview } from './BlackHolePreview';
import { diskInclinations } from './black-hole';
import { CameraControls } from './CameraControls';
import { MapGestureHelp } from './MapGestureHelp';
import type { SpaceRenderer } from './space-renderer';
import type { BlackHolePose, mountViewport, ObservationView, SkyMarker } from './viewport-controls';

const diskPresets = [
  { label: '정면', inclination: diskInclinations.faceOn },
  { label: '사선', inclination: diskInclinations.oblique },
  { label: '측면', inclination: diskInclinations.edgeOn },
];
const distanceNumber = new Intl.NumberFormat('ko-KR');

export function PlanetViewport({ system, view, canvas, active, renderer, available, frameReady, unavailable, travelling, onSelectBody, onMountFailed }: {
  system: StarSystem;
  view: ObservationView;
  canvas: RefObject<HTMLCanvasElement | null>;
  onSelectBody: (id: string) => void;
  onMountFailed: (system: StarSystem) => void;
  active: boolean;
  renderer?: SpaceRenderer;
  available: boolean;
  frameReady: boolean;
  unavailable: boolean;
  travelling: boolean;
}) {
  const { star, blackHole, planets } = system;
  const central = blackHole ?? star;
  const input = useRef<HTMLDivElement>(null);
  const dock = useRef<HTMLElement>(null);
  const viewport = useRef<ReturnType<typeof mountViewport>>(null);
  const [zoom, setZoom] = useState(1);
  const [mountFailed, setMountFailed] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [shown, setShown] = useState(view);
  const [flight, setFlight] = useState<ObservationView | null>(null);
  const [blackHolePose, setBlackHolePose] = useState<BlackHolePose>();
  const [markers, setMarkers] = useState<SkyMarker[]>([]);
  const [playing, setPlaying] = useState(() => !window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const controlsEnabled = mounted && frameReady && (!blackHole || blackHolePose !== undefined);
  const observationUnavailable = unavailable || mountFailed;
  const showFallback = observationUnavailable || (!available && view.kind !== 'map');
  const mapVisible = shown.kind === 'map' && controlsEnabled;
  const orbitEnabled = controlsEnabled && !flight && !travelling;
  const mapControls = view.kind === 'map';
  const lowerZoom = mapControls ? mapMinZoom : minZoom;
  const upperZoom = mapControls ? mapMaxZoom : maxZoom;
  const body = view.kind === 'planet' ? view.planet : central;
  const shownBody = shown.kind === 'planet' ? shown.planet : central;
  const viewKey = view.kind === 'planet' ? `planet/${view.planet.id}` : view.kind;
  const flying = Boolean((flight || travelling) && controlsEnabled);
  const subtitle = view.kind === 'map' ? `행성 ${planets.length}개` : body.type;
  const timeControlLabel = blackHole ? (playing ? '원반 일시정지' : '원반 재생') : (playing ? '시간 일시정지' : '시간 재생');

  useEffect(() => {
    const target = canvas.current!;
    const listeners = new AbortController();
    const { signal } = listeners;
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    motion.addEventListener('change', event => {
      if (event.matches) setPlaying(false);
    }, { signal });

    target.addEventListener('webglcontextlost', () => setBlackHolePose(undefined), { signal });
    void import('./viewport-controls').then(({ mountViewport }) => {
      if (signal.aborted || !renderer) return;
      viewport.current = mountViewport(renderer, target, input.current!, system, setZoom, setMarkers, setShown, setFlight, setBlackHolePose);
      setMounted(true);
    }).catch(error => {
      if (signal.aborted) return;
      console.warn('Planet renderer is unavailable', error);
      setMountFailed(true);
      onMountFailed(system);
    });
    return () => {
      listeners.abort();
      viewport.current?.dispose();
      viewport.current = null;
    };
  }, [renderer, canvas, system, onMountFailed]);

  useEffect(() => {
    if (mounted) viewport.current?.requestView(view);
  }, [mounted, view]);

  useEffect(() => {
    if (mounted) viewport.current?.setActive(active);
  }, [mounted, active]);

  useEffect(() => {
    if (mounted) viewport.current?.setTravelling(travelling);
  }, [mounted, travelling]);

  useEffect(() => {
    if (mounted) viewport.current?.setPlaying(playing);
  }, [mounted, playing]);

  useEffect(() => {
    if (active) dock.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active, view]);

  return (
    <section className="viewer" data-black-hole={Boolean(blackHole)} aria-labelledby="viewer-title">
      <div className="viewer-heading scene-heading">
        <div className="view-caption">
          <div key={viewKey} className="view-identity">
            <div className={`viewer-kicker ${view.kind === 'planet' || blackHole ? 'planet-code' : 'eyebrow'}`}>
              {view.kind === 'planet' ? view.planet.code : view.kind === 'map' ? system.architecture : blackHole ? system.code : '중심 항성'}
            </div>
            <h1 id="viewer-title" data-page-heading tabIndex={-1}>{view.kind === 'map' ? '궤도 지도' : body.name}</h1>
          </div>
          <p>{subtitle}</p>
        </div>
        {view.kind === 'map' && <a className="details-link hud-button" href={systemHref(system)}>행성 목록</a>}
        {view.kind === 'planet' && <a className="details-link hud-button" href={systemHref(system, `planet/${view.planet.id}/details`)}>행성 정보</a>}
        {view.kind === 'central' && <a className="details-link hud-button" href={centralHref(system)}>{blackHole ? '블랙홀 정보' : '항성 정보'}</a>}
      </div>
      <div className="stage" id="planet-view">
        {!available && !observationUnavailable && view.kind === 'map' && <OrbitMapPreview system={system} />}
        <div className="flight-status" role="status">{flying ? '비행 중' : ''}</div>
        <div ref={input} className="planet-input" tabIndex={orbitEnabled ? 0 : -1} role="img"
          aria-label={mapVisible ? '3D 궤도 지도' : `${shownBody.name} ${shown.kind === 'planet' ? '행성 지형' : blackHole ? '강착원반' : '광구'}`}
          aria-describedby="viewer-help" hidden={!orbitEnabled} />
        {controlsEnabled && !travelling && (
          <div className="sky-markers">
            {markers.map(({ id, name, x, y, distanceAu, selected, opacity, pointOpacity }) => {
              const entry = planets.find(candidate => candidate.id === id);
              const left = entry && planets.indexOf(entry) % 2 === 0;
              const destination = flight?.kind === 'planet' ? flight.planet.id === id
                : flight?.kind === 'central' && id === central.id;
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
        {!controlsEnabled && !observationUnavailable && (
          <p className="visually-hidden" role="status">3D 관측을 준비하는 중…</p>
        )}
        {!controlsEnabled && showFallback && (
          <div className="planet-fallback" key={viewKey}>
            {view.kind === 'map' ? (
              <ul className="fallback-list">
                <li><a href={centralHref(system, true)}>{central.name}</a></li>
                {planets.map(entry => (
                  <li key={entry.id}><a href={systemHref(system, `planet/${entry.id}`)}>{entry.name}</a></li>
                ))}
              </ul>
            ) : view.kind === 'central' ? (blackHole
              ? <BlackHolePreview className="black-hole-fallback" alt={`${central.name}의 그림자와 강착원반`} />
              : <div className="star-preview" role="img" aria-label={`${central.name} 미리보기`} />
            ) : (
              <PlanetPreview planet={view.planet} className="planet-fallback-preview" alt={`${view.planet.name} 미리보기`} size={planetFallbackSize} />
            )}
            {observationUnavailable && <p role="status">이 브라우저에서 3D 관측을 사용할 수 없습니다.</p>}
          </div>
        )}
      </div>
      <div className="viewer-footer">
        <div className="viewer-tools">
          <CameraControls label="관측 화면 조작" disabled={!orbitEnabled} atMin={zoom <= lowerZoom} atMax={zoom >= upperZoom}
            onZoom={direction => viewport.current?.adjustZoom(direction * .1)} onReset={() => viewport.current?.reset()}>
            <button type="button" aria-label={timeControlLabel}
              title={!blackHole && !playing ? '시간 재생 · 초당 30분' : timeControlLabel} disabled={!controlsEnabled || travelling}
              onClick={() => setPlaying(value => !value)}>
              <span key={String(playing)} className={playing ? 'pause-icon' : 'play-icon'} aria-hidden="true" />
            </button>
          </CameraControls>
          <p id="viewer-help" className="viewer-help">
            {mapControls ? <MapGestureHelp /> : blackHole ? (
              <>
                <span className="map-mouse-help">드래그 또는 방향키로 회전 · 스크롤로 확대</span>
                <span className="map-touch-help">드래그로 회전 · 두 손가락으로 확대</span>
              </>
            ) : '드래그로 회전 · 스크롤 또는 두 손가락으로 확대'}
          </p>
        </div>
        {blackHole ? (
          <div className="black-hole-dock">
            <div className="disk-presets" role="group" aria-label="강착원반 관측 각도">
              {diskPresets.map(({ label, inclination }) => (
                <button type="button" key={inclination} disabled={!orbitEnabled}
                  aria-pressed={blackHolePose?.inclination === inclination}
                  onClick={() => viewport.current?.setDiskInclination(inclination)}>{label}</button>
              ))}
            </div>
            {blackHolePose && available && (
              <dl className="black-hole-readings">
                <div><dt title="원반 정면에서 잰 각도">원반 경사각</dt><dd>{blackHolePose.inclination}°</dd></div>
                <div><dt>중심까지</dt><dd>{distanceNumber.format(blackHolePose.distanceKm)} km</dd></div>
              </dl>
            )}
          </div>
        ) : <nav ref={dock} className="body-dock" inert={travelling} aria-label="관측 대상">
          <a href={centralHref(system, true)} aria-current={view.kind === 'central' ? 'page' : undefined}>
            <span className="star-icon" aria-hidden="true" />{central.name}
          </a>
          {planets.map(planet => (
            <a key={planet.id} href={systemHref(system, `planet/${planet.id}`)}
              aria-current={view.kind === 'planet' && view.planet === planet ? 'page' : undefined}>
              <PlanetPreview planet={planet} />{planet.name}
            </a>
          ))}
        </nav>}
      </div>
    </section>
  );
}
