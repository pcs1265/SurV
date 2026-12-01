import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { distanceFromOrion, galaxyRadius, seededRandom, spiralPosition, systems, type StarSystem } from './galaxy';
import { centralHref, systemHref } from './navigation';
import { MapGestureHelp } from './MapGestureHelp';
import { BlackHolePreview } from './BlackHolePreview';
import { clamp } from './planets';
import { orbitLatitudeLimit, orbitSensitivity, orbitStep } from './camera-motion';
import { arrowPan, initialMapFraming, mapMaxZoom, mapMinZoom, mapPinch, mapPoint, mapWheelFactor, transformMap } from './map-motion';
import type { Vec3 } from './space-scene';
import type { createGalaxyRenderer } from './galaxy-renderer';
import { createGalaxyFallback } from './galaxy-fallback';

const initialCamera = { longitude: .24, latitude: Math.PI / 2 - .69, ...initialMapFraming };
const number = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 0 });
const random = seededRandom(7052031);
const dust = Array.from({ length: 6400 }, (_, index) => {
  const central = index < 1250;
  const radius = central ? 14500 * random() ** 2.35 : galaxyRadius * Math.sqrt(random());
  const breadth = (random() + random() + random() - 1.5) * (central ? 5 : .57);
  const height = (random() + random() - 1) * (central ? Math.min(4400, 900 + radius * .43) : 1700);
  const position = spiralPosition(radius, index % 4, breadth, height);
  const size = .42 + random() ** 3 * 1.65;
  const tone = random();
  return { position, size, tone, central };
});
const backgroundStars = Array.from({ length: 340 }, () => ({
  x: random(), y: random(), size: .3 + random() ** 3 * 1.15, opacity: .12 + random() * .34,
}));

function spectralColor(system: StarSystem) {
  if (system.blackHole) return '#ffb36e';
  const temperature = system.star.temperatureK;
  return temperature < 4000 ? '#ffa28a' : temperature < 5200 ? '#ffd099' : temperature < 6100 ? '#fff1c9' : '#cbdcff';
}

export function GalaxyMap({ active, selected, onSelect }: {
  active: boolean;
  selected: StarSystem;
  onSelect: (system: StarSystem) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const hdrCanvas = useRef<HTMLCanvasElement>(null);
  const renderer = useRef<ReturnType<typeof createGalaxyRenderer>>(null);
  const fallback = useRef<ReturnType<typeof createGalaxyFallback>>(undefined);
  const [hdrReady, setHdrReady] = useState(false);
  const field = useRef<HTMLDivElement>(null);
  const pointers = useRef(new Map<number, { x: number; y: number; type: string; pan: boolean; dragging: boolean }>());
  const pinch = useRef<ReturnType<typeof mapPinch> | null>(null);
  const [camera, setCamera] = useState(initialCamera);
  const [dragging, setDragging] = useState(false);
  const [bounds, setBounds] = useState({ width: 1, height: 1 });
  const [query, setQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const selectionTitle = useRef<HTMLHeadingElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const search = query.trim().toLowerCase();
  const orionDistance = distanceFromOrion(selected);
  const matching = systems.filter(system => {
    const central = system.blackHole ?? system.star;
    return `${system.name} ${system.code} ${system.architecture} ${central.type} ${system.blackHole?.catalogName ?? ''}`
      .toLowerCase().includes(search);
  });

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
      if (pointers.current.size || event.ctrlKey || !event.deltaY) return;
      event.preventDefault();
      const anchor = mapPoint(element, event.clientX, event.clientY);
      const factor = mapWheelFactor(event, element.clientHeight);
      setCamera(previous => transformMap(previous, factor, anchor));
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
  const scale = Math.min(width * .9, height * 1.23) / (2 * galaxyRadius) * camera.zoom;
  const cosLongitude = Math.cos(camera.longitude), sinLongitude = Math.sin(camera.longitude);
  const cosLatitude = Math.cos(camera.latitude), sinLatitude = Math.sin(camera.latitude);
  function project([x, y, z]: Vec3) {
    const across = x * cosLongitude + z * sinLongitude;
    const depth = -x * sinLongitude + z * cosLongitude;
    return {
      x: (.5 + camera.panX) * width + across * scale,
      y: (.5 + camera.panY) * height + (depth * sinLatitude - y * cosLatitude) * scale,
    };
  }

  useEffect(() => {
    const target = hdrCanvas.current;
    if (!target) return;
    const controller = new AbortController();
    const { signal } = controller;
    target.addEventListener('webglcontextlost', event => {
      event.preventDefault();
      setHdrReady(false);
    }, { signal });
    target.addEventListener('webglcontextrestored', () => setHdrReady(true), { signal });
    void import('./galaxy-renderer').then(({ createGalaxyRenderer }) => {
      if (signal.aborted) return;
      renderer.current = createGalaxyRenderer(target, dust, backgroundStars);
      setHdrReady(true);
    }).catch(error => {
      if (!signal.aborted) console.warn('Galaxy renderer is unavailable', error);
    });
    return () => {
      controller.abort();
      renderer.current?.dispose();
      renderer.current = null;
    };
  }, []);

  useEffect(() => {
    if (!active) return;
    const core = project([0, 0, 0]);
    if (hdrReady && renderer.current) {
      renderer.current.draw(width, height, scale, core.x, core.y, camera.longitude, camera.latitude);
      return;
    }
    const target = canvas.current;
    if (!target) return;
    fallback.current ??= createGalaxyFallback(target, dust, backgroundStars);
    fallback.current?.draw(width, height, scale, Math.max(.18, Math.abs(sinLatitude)), core, project);
  });

  function rotate(longitude: number, latitude: number) {
    setCamera(previous => ({
      ...previous, longitude: previous.longitude + longitude,
      latitude: clamp(previous.latitude + latitude, -orbitLatitudeLimit, orbitLatitudeLimit),
    }));
  }

  function zoom(factor: number) {
    setCamera(previous => transformMap(previous, factor));
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget || pointers.current.size || event.ctrlKey || event.metaKey) return;
    const direction = arrowPan(event.key, event.shiftKey ? undefined : orbitStep);
    if (direction) {
      if (event.shiftKey) setCamera(previous => transformMap(previous, 1, undefined, direction));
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
      setCamera(previous => transformMap(previous, next.distance / previousPinch.distance, previousPinch.midpoint, next.midpoint));
      pinch.current = next;
    } else if (point.pan) {
      const pan = { x: dx / width, y: dy / height };
      setCamera(previous => transformMap(previous, 1, undefined, pan));
    } else {
      const sensitivity = orbitSensitivity(width, height);
      rotate(dx * sensitivity, dy * sensitivity);
    }
  }

  const scaleDistance = 10 ** Math.floor(Math.log10(Math.min(90, width * .3) / scale));
  return (
    <div className="galaxy-screen" hidden={!active}>
      <section className="galaxy-map-panel" aria-label="은하 전경">
        <div className="galaxy-heading">
          <h1 data-page-heading tabIndex={-1}>은하 지도</h1>
          <p>{systems.length}개 관측 대상</p>
        </div>
        <div ref={field} className={`galaxy-field${dragging ? ' dragging' : ''}`} tabIndex={0}
          role="group" aria-label="3D 은하 지도 조작" aria-describedby="galaxy-help"
          onContextMenu={event => event.preventDefault()} onKeyDown={onKeyDown} onPointerDown={onPointerDown} onPointerMove={onPointerMove}
          onLostPointerCapture={event => {
            if (event.target === event.currentTarget && pointers.current.has(event.pointerId)) clearPointers(event.currentTarget);
          }}>
          <canvas ref={canvas} className="galaxy-canvas" aria-hidden="true" hidden={hdrReady} />
          <canvas ref={hdrCanvas} className="galaxy-canvas" aria-hidden="true" hidden={!hdrReady} />
          <div className="galaxy-markers">
            {systems.map(system => {
              const point = project(system.position);
              if (point.x < 13 || point.x > width - 13 || point.y < 13 || point.y > height - 13) return null;
              return (
                <button key={system.id} type="button" className="galaxy-marker" data-black-hole={Boolean(system.blackHole)}
                  aria-label={`${system.name}${system.blackHole ? '' : ' 항성계'} 선택`} aria-pressed={system === selected}
                  data-label-left={point.x > width - 85}
                  title={system.name} onClick={() => onSelect(system)}
                  style={{ left: point.x, top: point.y, '--star-color': spectralColor(system) } as CSSProperties}>
                  {(system === selected || system.id === 'orion' || system.blackHole) && <span aria-hidden="true">{system.name}</span>}
                </button>
              );
            })}
          </div>
          <div className="galaxy-scale" aria-hidden="true">
            <span style={{ width: scaleDistance * scale }} />
            {number.format(scaleDistance)} 광년
          </div>
        </div>
        <div className="galaxy-tools">
          <p id="galaxy-help"><MapGestureHelp /></p>
          <div className="controls" role="group" aria-label="은하 지도 조작">
            <button type="button" aria-label="은하 지도 축소" disabled={camera.zoom <= mapMinZoom} onClick={() => zoom(1 / 1.2)}>−</button>
            <button type="button" aria-label="은하 지도 확대" disabled={camera.zoom >= mapMaxZoom} onClick={() => zoom(1.2)}>+</button>
            <button type="button" aria-label="은하 지도 초기화" onClick={() => setCamera(initialCamera)}>
              <span className="reset-icon" aria-hidden="true" />
            </button>
          </div>
        </div>
      </section>
      <aside className="galaxy-sidebar" data-search-open={searchOpen} aria-label="관측 대상 탐색">
        <button className="galaxy-search-toggle" type="button" aria-controls="galaxy-directory"
          aria-expanded={searchOpen} onClick={() => {
            setSearchOpen(!searchOpen);
            if (!searchOpen) requestAnimationFrame(() => searchInput.current?.focus());
          }}>{searchOpen ? '선택한 대상' : '관측 대상 검색'}</button>
        <section className="galaxy-selection" aria-labelledby="galaxy-selection-title">
          <div className="galaxy-selection-heading" key={selected.id}>
            <span className={`system-star${selected.blackHole ? ' black-hole-icon' : ''}`}
              style={{ '--star-color': spectralColor(selected) } as CSSProperties} aria-hidden="true" />
            <div>
              <p className="planet-code">{selected.code}</p>
              <h2 id="galaxy-selection-title" ref={selectionTitle} tabIndex={-1}>{selected.name}{selected.blackHole ? '' : ' 항성계'}</h2>
            </div>
          </div>
          {selected.blackHole && <BlackHolePreview className="black-hole-map-preview" />}
          <dl className="metrics" key={`metrics/${selected.id}`}>
            {selected.blackHole ? <div><dt>유형</dt><dd>{selected.blackHole.type}</dd></div> : (
              <>
                <div><dt>궤도 배치</dt><dd>{selected.architecture}</dd></div>
                <div><dt>중심 항성</dt><dd>{selected.star.type}</dd></div>
                <div><dt>행성</dt><dd>{selected.planets.length}개</dd></div>
              </>
            )}
            {orionDistance > 0 && <div><dt>오리온에서</dt><dd>{number.format(orionDistance)} 광년</dd></div>}
          </dl>
          <div className="galaxy-actions">
            <a className="galaxy-primary" href={selected.blackHole ? centralHref(selected, true) : systemHref(selected, 'orbits')}>
              {selected.blackHole ? '블랙홀 관측' : '궤도 지도 열기'}
            </a>
            <a className="details-link" href={selected.blackHole ? centralHref(selected) : systemHref(selected)}>
              {selected.blackHole ? '블랙홀 정보' : '행성 목록'}
            </a>
          </div>
        </section>
        <section className="galaxy-directory" id="galaxy-directory" aria-labelledby="galaxy-directory-title">
          <h2 id="galaxy-directory-title">관측 대상 목록</h2>
          <input ref={searchInput} aria-label="관측 대상 검색" type="search" placeholder="이름, 코드, 유형 검색" value={query}
            onChange={event => setQuery(event.currentTarget.value)} />
          <ul className="galaxy-results">
            {matching.map(system => (
              <li key={system.id}>
                <button type="button" aria-pressed={system === selected} onClick={() => {
                  onSelect(system);
                  if (searchOpen) {
                    setSearchOpen(false);
                    requestAnimationFrame(() => selectionTitle.current?.focus());
                  }
                }}>
                  <span>{system.name}<span className="system-architecture">{system.architecture}</span></span><small>{system.code}</small>
                </button>
              </li>
            ))}
          </ul>
          {matching.length === 0 && <p role="status">일치하는 대상이 없습니다.</p>}
        </section>
      </aside>
    </div>
  );
}
