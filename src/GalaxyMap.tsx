import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { distanceFromOrion, systems, type StarSystem } from './galaxy';
import { centralHref, systemHref } from './navigation';
import { MapGestureHelp } from './MapGestureHelp';
import { CameraControls } from './CameraControls';
import { clamp } from './planets';
import { orbitLatitudeLimit, orbitSensitivity, orbitStep } from './camera-motion';
import { arrowPan, mapMaxZoom, mapMinZoom, mapPinch, mapPoint, mapWheelFactor } from './map-motion';
import { createGalaxyFrame, galaxyProjection, galaxyScale, moveGalaxyCamera, type GalaxyControls } from './galaxy-camera';
import type { SpaceRenderer } from './space-renderer';
import type { createGalaxyFallback } from './galaxy-fallback';

const initialCamera: GalaxyControls = { longitude: .24, latitude: .88, zoom: 1, pivot: [0, 0, 0] };
const number = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 0 });
const searchCatalog = systems.map(system => {
  const central = system.blackHole ?? system.star;
  const keywords = `${system.name} ${system.code} ${system.architecture} ${central.type} ${system.blackHole?.catalogName ?? ''}`.toLowerCase();
  return { system, keywords };
});
function spectralColor(system: StarSystem) {
  if (system.blackHole) return '#ffb36e';
  const temperature = system.star.temperatureK;
  return temperature < 4000 ? '#ffa28a' : temperature < 5200 ? '#ffd099' : temperature < 6100 ? '#fff1c9' : '#cbdcff';
}

export function GalaxyMap({ active, pending, departing, selected, onSelect, renderer, frameReady, travelling }: {
  active: boolean;
  pending: boolean;
  departing: boolean;
  selected: StarSystem;
  onSelect: (system: StarSystem) => void;
  renderer?: SpaceRenderer;
  frameReady: boolean;
  travelling: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const fallback = useRef<ReturnType<typeof createGalaxyFallback>>(undefined);
  const field = useRef<HTMLDivElement>(null);
  const markerLayer = useRef<HTMLDivElement>(null);
  const pointers = useRef(new Map<number, { x: number; y: number; type: string; pan: boolean; dragging: boolean }>());
  const pinch = useRef<ReturnType<typeof mapPinch> | null>(null);
  const [camera, setCamera] = useState(initialCamera);
  const [dragging, setDragging] = useState(false);
  const [bounds, setBounds] = useState({ width: 1, height: 1 });
  const [query, setQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const selectionTitle = useRef<HTMLHeadingElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const searchToggle = useRef<HTMLButtonElement>(null);
  const search = query.trim().toLowerCase();
  const orionDistance = distanceFromOrion(selected);
  const matching = useMemo(() => searchCatalog.filter(({ keywords }) => keywords.includes(search)), [search]);

  function clearPointers(element: HTMLElement) {
    const activePointers = [...pointers.current.keys()];
    pointers.current.clear();
    pinch.current = null;
    for (const id of activePointers) {
      if (element.hasPointerCapture(id)) element.releasePointerCapture(id);
    }
    setDragging(false);
  }

  useEffect(() => {
    const element = field.current;
    if (!element || !active) return;
    const size = () => {
      const { width, height } = element.getBoundingClientRect();
      setBounds({ width: Math.max(1, width), height: Math.max(1, height) });
    };
    const wheel = (event: WheelEvent) => {
      if (element.inert || pointers.current.size || event.ctrlKey || !event.deltaY) return;
      event.preventDefault();
      const anchor = mapPoint(element, event.clientX, event.clientY);
      const factor = mapWheelFactor(event, element.clientHeight);
      setCamera(previous => moveGalaxyCamera(previous, element.clientWidth, element.clientHeight, factor, anchor));
    };
    const observer = new ResizeObserver(size);
    const release = (event: globalThis.PointerEvent) => {
      if (pointers.current.has(event.pointerId)) clearPointers(element);
    };
    size();
    observer.observe(element);
    element.addEventListener('wheel', wheel, { passive: false });
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    return () => {
      observer.disconnect();
      element.removeEventListener('wheel', wheel);
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
      clearPointers(element);
    };
  }, [active]);

  const { width, height } = bounds;
  const galaxyFrame = useMemo(() => createGalaxyFrame(camera, width, height), [camera, width, height]);
  const scale = galaxyScale(galaxyFrame, camera.pivot);
  const project = useMemo(() => galaxyProjection(galaxyFrame), [galaxyFrame]);
  const markerButtons = useMemo(() => systems.map(system => (
    <button key={system.id} type="button" className="galaxy-marker" hidden data-black-hole={Boolean(system.blackHole)}
      aria-label={`${system.name}${system.blackHole ? '' : ' 항성계'} 선택`} aria-pressed={system === selected}
      title={system.name} onClick={() => onSelect(system)}
      style={{ '--star-color': spectralColor(system) } as CSSProperties}>
      {(system === selected || system.id === 'orion' || system.blackHole) && <span aria-hidden="true">{system.name}</span>}
    </button>
  )), [onSelect, selected]);

  useLayoutEffect(() => {
    if (!active || width <= 1 || height <= 1) return;
    renderer?.setGalaxy(galaxyFrame);
  }, [active, galaxyFrame, height, renderer, width]);

  useLayoutEffect(() => {
    if (!active || travelling || !markerLayer.current) return;
    const markers = markerLayer.current.children;
    for (const [index, system] of systems.entries()) {
      const button = markers[index] as HTMLButtonElement;
      const point = project(system.position);
      const onScreen = point && point.x >= 13 && point.x <= width - 13 && point.y >= 13 && point.y <= height - 13;
      if (button.hidden === Boolean(onScreen)) button.hidden = !onScreen;
      if (!onScreen) continue;
      button.style.transform = `translate(${point.x}px, ${point.y}px) translate(-50%, -50%)`;
      const labelLeft = String(point.x > width - 110);
      if (button.dataset.labelLeft !== labelLeft) button.dataset.labelLeft = labelLeft;
    }
  }, [active, height, project, travelling, width]);

  useEffect(() => {
    if (frameReady) fallback.current = undefined;
    if (!active || width <= 1 || height <= 1 || frameReady) return;
    const target = canvas.current;
    if (!target) return;
    if (fallback.current) {
      fallback.current.draw(galaxyFrame, project);
      return;
    }
    let cancelled = false;
    void import('./galaxy-fallback').then(({ createGalaxyFallback }) => {
      if (cancelled) return;
      fallback.current = createGalaxyFallback(target);
      fallback.current?.draw(galaxyFrame, project);
    }).catch(error => {
      if (!cancelled) console.warn('Galaxy fallback is unavailable', error);
    });
    return () => { cancelled = true; };
  }, [active, frameReady, galaxyFrame, height, project, width]);

  function rotate(longitude: number, latitude: number) {
    setCamera(previous => ({
      ...previous, longitude: previous.longitude + longitude,
      latitude: clamp(previous.latitude + latitude, -orbitLatitudeLimit, orbitLatitudeLimit),
    }));
  }

  function zoom(factor: number) {
    setCamera(previous => moveGalaxyCamera(previous, width, height, factor));
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget || pointers.current.size || event.ctrlKey || event.metaKey) return;
    const direction = arrowPan(event.key, event.shiftKey ? undefined : orbitStep);
    if (direction) {
      if (event.shiftKey) setCamera(previous => moveGalaxyCamera(previous, width, height, 1, undefined, direction));
      else rotate(-direction.x, direction.y);
    } else if (event.key === '+' || event.key === '=') zoom(1.2);
    else if (event.key === '-') zoom(1 / 1.2);
    else if (event.key === 'Home') setCamera(initialCamera);
    else return;
    event.preventDefault();
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    const marker = (event.target as HTMLElement).closest('button');
    const existing = pointers.current.values().next().value;
    if ((event.button !== 0 && event.button !== 2) || pointers.current.size >= 2
      || (existing && (event.pointerType !== 'touch' || existing.type !== 'touch'))) return;
    const pan = event.shiftKey || event.button === 2;
    const dragging = !marker || pan;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY, type: event.pointerType, pan, dragging });
    if (pointers.current.size === 2) {
      pinch.current = mapPinch(event.currentTarget, pointers.current.values());
      for (const [id, point] of pointers.current) {
        point.dragging = true;
        event.currentTarget.setPointerCapture(id);
      }
      setDragging(true);
    } else if (dragging) {
      event.currentTarget.setPointerCapture(event.pointerId);
      setDragging(true);
    }
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const point = pointers.current.get(event.pointerId);
    if (!point) return;
    if (!point.dragging) {
      const travel = Math.hypot(event.clientX - point.x, event.clientY - point.y);
      if (travel < 5) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      setDragging(true);
      point.dragging = true;
      point.x = event.clientX;
      point.y = event.clientY;
      return;
    }
    const dx = event.clientX - point.x, dy = event.clientY - point.y;
    point.x = event.clientX;
    point.y = event.clientY;
    const previousPinch = pinch.current;
    if (previousPinch) {
      const next = mapPinch(event.currentTarget, pointers.current.values());
      setCamera(previous => moveGalaxyCamera(previous, width, height, next.distance / previousPinch.distance, previousPinch.midpoint, next.midpoint));
      pinch.current = next;
    } else if (point.pan) {
      const pan = { x: dx / width, y: dy / height };
      setCamera(previous => moveGalaxyCamera(previous, width, height, 1, undefined, pan));
    } else {
      const sensitivity = orbitSensitivity(width, height);
      rotate(dx * sensitivity, dy * sensitivity);
    }
  }

  useEffect(() => {
    if (!active || !searchOpen) return;
    searchInput.current?.focus({ preventScroll: true });
    function escape(event: globalThis.KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setSearchOpen(false);
      searchToggle.current?.focus();
    }
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [active, searchOpen]);

  function selectFromSearch(system: StarSystem) {
    const point = project(system.position);
    if (!point || point.x < width * .15 || point.x > width * .85 || point.y < height * .18 || point.y > height * .75) {
      setCamera(previous => ({ ...previous, pivot: system.position }));
    }
    onSelect(system);
    setSearchOpen(false);
    requestAnimationFrame(() => selectionTitle.current?.focus({ preventScroll: true }));
  }

  const maxScaleDistance = Math.min(90, width * .3) / scale;
  const scaleMagnitude = 10 ** Math.floor(Math.log10(maxScaleDistance));
  const scaleDistance = ([5, 2, 1].find(step => step * scaleMagnitude <= maxScaleDistance) ?? 1) * scaleMagnitude;
  const central = selected.blackHole ?? selected.star;
  return (
    <section className="galaxy-screen" hidden={!active} data-pending={pending} inert={pending} aria-labelledby="galaxy-title">
      <div className="galaxy-heading scene-heading">
        <div>
          <h1 id="galaxy-title" data-page-heading tabIndex={-1}>은하 지도</h1>
          <p>{systems.length}개 관측 대상</p>
        </div>
        <button ref={searchToggle} className="details-link hud-button galaxy-search-toggle" type="button"
          disabled={travelling} aria-controls="galaxy-directory" aria-expanded={searchOpen}
          onClick={() => setSearchOpen(!searchOpen)}>
          <span className="search-icon" aria-hidden="true" />{searchOpen ? '검색 닫기' : '대상 검색'}
        </button>
      </div>
      <div ref={field} className={`galaxy-field${dragging ? ' dragging' : ''}`} tabIndex={0}
        inert={travelling} role="group" aria-label="3D 은하 지도 조작" aria-describedby="galaxy-help"
        onContextMenu={event => event.preventDefault()} onKeyDown={onKeyDown} onPointerDown={onPointerDown} onPointerMove={onPointerMove}
        onLostPointerCapture={event => {
          if (event.target === event.currentTarget && pointers.current.has(event.pointerId)) clearPointers(event.currentTarget);
        }}>
        {!frameReady && <canvas ref={canvas} className="galaxy-canvas" aria-hidden="true" />}
        <div ref={markerLayer} className="galaxy-markers" hidden={travelling}>
          {active && !travelling && markerButtons}
        </div>
      </div>
      <div className="flight-status" role="status">{travelling ? (departing ? '관측 대상으로 비행 중' : '은하 지도로 비행 중') : ''}</div>
      <div className="galaxy-footer">
        <section className="galaxy-selection hud-panel" aria-labelledby="galaxy-selection-title">
          <div className="galaxy-selection-heading" key={selected.id}>
            <span className={`system-star${selected.blackHole ? ' black-hole-icon' : ''}`}
              style={{ '--star-color': spectralColor(selected) } as CSSProperties} aria-hidden="true" />
            <div>
              <p className="planet-code">{selected.code}</p>
              <h2 id="galaxy-selection-title" ref={selectionTitle} tabIndex={-1}>{selected.name}</h2>
            </div>
          </div>
          <p className="target-meta">
            <span>{central.type}</span>
            {!selected.blackHole && <span>행성 {selected.planets.length}개</span>}
            {orionDistance > 0 && <span title="오리온으로부터의 거리">오리온에서 {number.format(orionDistance)} 광년</span>}
          </p>
          <div className="galaxy-actions" inert={travelling}>
            <a className="galaxy-primary" href={selected.blackHole ? centralHref(selected, true) : systemHref(selected, 'orbits')}>
              {selected.blackHole ? '블랙홀 관측' : '궤도 지도 열기'}
            </a>
            <a className="details-link" href={selected.blackHole ? centralHref(selected) : systemHref(selected)}>
              {selected.blackHole ? '블랙홀 정보' : '행성 목록'}
            </a>
          </div>
        </section>
        <div className="galaxy-tools">
          <CameraControls label="은하 지도 조작" disabled={travelling} atMin={camera.zoom <= mapMinZoom} atMax={camera.zoom >= mapMaxZoom}
            onZoom={direction => zoom(1.2 ** direction)} onReset={() => setCamera(initialCamera)} />
          <div className="galaxy-scale" aria-hidden="true">
            <span style={{ width: scaleDistance * scale }} />{number.format(scaleDistance)} 광년
          </div>
          <p id="galaxy-help"><MapGestureHelp /></p>
        </div>
      </div>
      <section className="galaxy-directory hud-panel" id="galaxy-directory" aria-label="관측 대상 목록" hidden={!searchOpen || travelling}>
        <input ref={searchInput} aria-label="관측 대상 검색" type="search" placeholder="이름, 코드, 유형 검색" value={query}
          onChange={event => setQuery(event.currentTarget.value)}
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing || matching.length !== 1) return;
            event.preventDefault();
            selectFromSearch(matching[0].system);
          }} />
        {searchOpen && <ul className="galaxy-results">
          {matching.map(({ system }) => (
            <li key={system.id}>
              <button type="button" aria-pressed={system === selected} onClick={() => selectFromSearch(system)}>
                <span>{system.name}<span className="system-architecture">{system.architecture}</span></span><small>{system.code}</small>
              </button>
            </li>
          ))}
        </ul>}
        {searchOpen && matching.length === 0 && <p role="status">일치하는 대상이 없습니다.</p>}
      </section>
    </section>
  );
}
