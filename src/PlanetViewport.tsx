import { useEffect, useImperativeHandle, useRef, useState, type CSSProperties, type Ref, type RefObject } from 'react';
import type { StarSystem } from './galaxy';
import { centralHref, systemHref } from './navigation';
import { OrbitMapPreview } from './OrbitMapPreview';
import { PlanetPreview } from './PlanetPreview';
import { planetFallbackSize } from './planet-preview-source';
import { BlackHolePreview } from './BlackHolePreview';
import type { CameraStatus } from './ExplorerHud';
import type { SpaceRenderer } from './space-renderer';
import type { BlackHolePose, mountViewport, ObservationView, SkyMarker, ZoomLimit } from './viewport-controls';

export interface ViewportActions {
  zoom: (direction: -1 | 1) => void;
  reset: () => void;
  togglePlaying: () => void;
  setDiskInclination: (inclination: number) => void;
}

export interface ViewportStatus extends CameraStatus {
  timeEnabled: boolean;
  playing: boolean;
  flying: boolean;
  blackHolePose?: BlackHolePose;
}

export function PlanetViewport({ ref, system, view, canvas, active, renderer, available, frameReady, unavailable, travelling, onSelectBody, onMountFailed, onCameraStatus }: {
  ref: Ref<ViewportActions>;
  onCameraStatus: (status: ViewportStatus) => void;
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
  const viewport = useRef<ReturnType<typeof mountViewport>>(null);
  const [zoomLimit, setZoomLimit] = useState<ZoomLimit>(null);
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
  const shownBody = shown.kind === 'planet' ? shown.planet : central;
  const viewKey = view.kind === 'planet' ? `planet/${view.planet.id}` : view.kind;
  const flying = Boolean(flight && !travelling && controlsEnabled);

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
      viewport.current = mountViewport(renderer, target, input.current!, system, setZoomLimit, setMarkers, setShown, setFlight, setBlackHolePose);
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

  useImperativeHandle(ref, () => ({
    zoom: direction => viewport.current?.adjustZoom(direction * .1),
    reset: () => viewport.current?.reset(),
    togglePlaying: () => setPlaying(value => !value),
    setDiskInclination: inclination => viewport.current?.setDiskInclination(inclination),
  }), []);

  useEffect(() => {
    onCameraStatus({
      enabled: orbitEnabled, atMin: zoomLimit === 'minimum', atMax: zoomLimit === 'maximum',
      timeEnabled: controlsEnabled, playing, flying, blackHolePose,
    });
  }, [blackHolePose, controlsEnabled, flying, onCameraStatus, orbitEnabled, playing, zoomLimit]);

  return (
    <>
      {!available && !observationUnavailable && view.kind === 'map' && <OrbitMapPreview system={system} />}
      <div ref={input} className="planet-input" tabIndex={orbitEnabled ? 0 : -1} role="img"
        aria-label={mapVisible ? '3D 궤도 지도' : `${shownBody.name} ${shown.kind === 'planet' ? '행성 지형' : blackHole ? '강착원반' : '광구'}`}
        aria-describedby="explorer-help" hidden={!orbitEnabled} />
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
    </>
  );
}
