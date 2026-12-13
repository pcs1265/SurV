import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type CSSProperties, type Ref, type RefObject } from 'react';
import { layoutMarkerLabels } from './marker-layout';
import type { StarSystem } from './galaxy';
import type { CameraStatus } from './ExplorerHud';
import type { SpaceRenderer } from './space-renderer';
import type { BlackHolePose, mountViewport, ObservationView, SkyMarker, ZoomLimit } from './viewport-controls';

export interface ViewportActions {
  zoom: (direction: -1 | 1) => void;
  reset: () => void;
  togglePlaying: () => void;
  toggleTimeAcceleration: () => void;
  setDiskInclination: (inclination: number) => void;
}

export interface ViewportStatus extends CameraStatus {
  timeEnabled: boolean;
  playing: boolean;
  timeAccelerated: boolean;
  flying: boolean;
  blackHolePose?: BlackHolePose;
}

export function PlanetViewport({ ref, system, view, canvas, active, renderer, frameReady, travelling, selectedBodyId, onSelectBody, onError, onCameraStatus }: {
  ref: Ref<ViewportActions>;
  onCameraStatus: (status: ViewportStatus) => void;
  system: StarSystem;
  view: ObservationView;
  canvas: RefObject<HTMLCanvasElement | null>;
  selectedBodyId?: string;
  onSelectBody: (id: string) => void;
  onError: (error: unknown) => void;
  active: boolean;
  renderer?: SpaceRenderer;
  frameReady: boolean;
  travelling: boolean;
}) {
  const { star, blackHole, planets } = system;
  const central = blackHole ?? star;
  const input = useRef<HTMLDivElement>(null);
  const markerLayer = useRef<HTMLDivElement>(null);
  const viewport = useRef<ReturnType<typeof mountViewport>>(null);
  const [zoomLimit, setZoomLimit] = useState<ZoomLimit>(null);
  const [mounted, setMounted] = useState(false);
  const [shown, setShown] = useState(view);
  const [flight, setFlight] = useState<ObservationView | null>(null);
  const [blackHolePose, setBlackHolePose] = useState<BlackHolePose>();
  const [markers, setMarkers] = useState<SkyMarker[]>([]);
  const [playing, setPlaying] = useState(() => !window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [timeAccelerated, setTimeAccelerated] = useState(false);
  const controlsEnabled = mounted && frameReady && (!blackHole || blackHolePose !== undefined);
  const mapVisible = shown.kind === 'map' && controlsEnabled;
  const orbitEnabled = controlsEnabled && !flight && !travelling;
  const shownBody = shown.kind === 'planet' ? shown.planet
    : shown.kind === 'central' && system.binary && shown.bodyId === system.binary.companion.id ? system.binary.companion : central;
  const flying = Boolean(flight && !travelling && controlsEnabled);

  useEffect(() => {
    setMounted(false);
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
      if (!signal.aborted) onError(error);
    });
    return () => {
      listeners.abort();
      viewport.current?.dispose();
      viewport.current = null;
    };
  }, [renderer, canvas, system, onError]);

  useEffect(() => {
    if (mounted) viewport.current?.requestView(view);
  }, [mounted, view]);

  useEffect(() => {
    if (mounted) viewport.current?.setSelectedBody(selectedBodyId);
  }, [mounted, selectedBodyId]);

  useEffect(() => {
    if (mounted) viewport.current?.setActive(active);
  }, [mounted, active]);

  useEffect(() => {
    if (mounted) viewport.current?.setTravelling(travelling);
  }, [mounted, travelling]);

  useEffect(() => {
    if (mounted) viewport.current?.setClock(playing, timeAccelerated ? 86_400 : 1);
  }, [mounted, playing, timeAccelerated]);

  useImperativeHandle(ref, () => ({
    zoom: direction => viewport.current?.adjustZoom(direction),
    reset: () => viewport.current?.reset(),
    togglePlaying: () => setPlaying(value => !value),
    toggleTimeAcceleration: () => setTimeAccelerated(value => !value),
    setDiskInclination: inclination => viewport.current?.setDiskInclination(inclination),
  }), []);

  useEffect(() => {
    onCameraStatus({
      enabled: orbitEnabled, atMin: zoomLimit === 'minimum', atMax: zoomLimit === 'maximum',
      timeEnabled: controlsEnabled, playing, timeAccelerated, flying, blackHolePose,
    });
  }, [blackHolePose, controlsEnabled, flying, onCameraStatus, orbitEnabled, playing, timeAccelerated, zoomLimit]);

  useLayoutEffect(() => {
    const layer = markerLayer.current;
    if (!layer) return;
    const { clientWidth: width, clientHeight: height } = layer;
    const entries = markers.flatMap((marker, index) => {
      const markerElement = layer.children[index];
      const button = markerElement?.querySelector<HTMLButtonElement>('.marker-dot');
      const element = button?.querySelector<HTMLElement>('.marker-label');
      if (!button || !element) return [];
      const star = element.classList.contains('marker-star');
      const destination = markerElement.classList.contains('marker-destination');
      return [{ id: marker.id, x: marker.x * width, y: marker.y * height, element,
        anchorOffset: button.offsetWidth / 2,
        priority: destination ? 3 : star ? 2 : 1,
        preferLeft: markerElement.classList.contains('marker-left') }];
    });
    layoutMarkerLabels(entries, width, height);
  });

  return (
    <>
      <div ref={input} className="planet-input" tabIndex={orbitEnabled ? 0 : -1} role="img"
        aria-label={mapVisible ? '3D 궤도 지도' : `${shownBody.name} ${shown.kind === 'planet' ? ('parent' in shown.planet ? '위성 지형' : '행성 지형') : blackHole ? '강착원반' : '광구'}`}
        aria-describedby="explorer-help" hidden={!orbitEnabled} />
      {controlsEnabled && !travelling && (
        <div ref={markerLayer} className="sky-markers">
          {markers.map(({ id, name, x, y, distanceAu, moon, selected: mapSelected, opacity, pointOpacity }) => {
            const entry = planets.find(candidate => candidate.id === id);
            const left = entry ? planets.indexOf(entry) % 2 === 0 : id === system.binary?.companion.id;
            const selected = selectedBodyId ? selectedBodyId === id : mapSelected;
            const destination = flight?.kind === 'planet' ? flight.planet.id === id
              : flight?.kind === 'central' && id === (flight.bodyId ?? central.id);
            return (
              <div key={id} className={`sky-marker${left ? ' marker-left' : ''}${selected ? ' marker-selected' : ''}${destination ? ' marker-destination' : ''}`}
                style={{
                  left: `${x * 100}%`, top: `${y * 100}%`, opacity,
                  '--point-opacity': pointOpacity,
                } as CSSProperties}>
                <button type="button" className="marker-dot" aria-label={`${name} 선택`} aria-pressed={selected}
                  title={moon || (mapVisible && !entry) || !distanceAu ? name : `${name} · ${distanceAu.toFixed(2)} AU`} onClick={() => onSelectBody(id)}>
                  <span className={`marker-label marker-callout${entry || moon ? '' : ' marker-star'}`} aria-hidden="true">{name}</span>
                </button>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
