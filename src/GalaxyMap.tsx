import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { distanceFromOrion, galaxyRadius, seededRandom, spiralPosition, systems, type StarSystem } from './galaxy';
import { systemHref } from './navigation';
import { clamp } from './planets';
import { arrowPan, initialMapFraming, mapMaxZoom, mapMinZoom, mapPoint, mapWheelFactor, transformMap } from './map-motion';
import type { Vec3 } from './space-scene';

const initialCamera = { yaw: -.24, pitch: .69, ...initialMapFraming };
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
  const temperature = system.star.temperatureK;
  return temperature < 4000 ? '#ffa28a' : temperature < 5200 ? '#ffd099' : temperature < 6100 ? '#fff1c9' : '#cbdcff';
}

export function GalaxyMap({ active, selected, onSelect }: {
  active: boolean;
  selected: StarSystem;
  onSelect: (system: StarSystem) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const field = useRef<HTMLDivElement>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const [camera, setCamera] = useState(initialCamera);
  const [dragging, setDragging] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [bounds, setBounds] = useState({ width: 1, height: 1 });
  const [query, setQuery] = useState('');
  const search = query.trim().toLowerCase();
  const orionDistance = distanceFromOrion(selected);
  const matching = systems.filter(system => `${system.name} ${system.code} ${system.architecture}`.toLowerCase().includes(search));

  useEffect(() => {
    const element = field.current;
    if (!element || !active) return;
    const size = () => {
      const { width, height } = element.getBoundingClientRect();
      setBounds({ width: Math.max(1, width), height: Math.max(1, height) });
    };
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || !event.deltaY) return;
      event.preventDefault();
      const anchor = mapPoint(element, event.clientX, event.clientY);
      const factor = mapWheelFactor(event, element.clientHeight);
      setCamera(previous => transformMap(previous, factor, anchor));
    };
    const observer = new ResizeObserver(size);
    size();
    observer.observe(element);
    element.addEventListener('wheel', wheel, { passive: false });
    return () => {
      observer.disconnect();
      element.removeEventListener('wheel', wheel);
      pointers.current.clear();
    };
  }, [active]);

  const { width, height } = bounds;
  const scale = Math.min(width * .9, height * 1.23) / (2 * galaxyRadius) * camera.zoom;
  const cosYaw = Math.cos(camera.yaw), sinYaw = Math.sin(camera.yaw);
  const cosPitch = Math.cos(camera.pitch), sinPitch = Math.sin(camera.pitch);
  function project([x, y, z]: Vec3) {
    const across = x * cosYaw - z * sinYaw;
    const depth = x * sinYaw + z * cosYaw;
    return {
      x: (.5 + camera.panX) * width + across * scale,
      y: (.5 + camera.panY) * height + (depth * cosPitch - y * sinPitch) * scale,
    };
  }

  useEffect(() => {
    const target = canvas.current;
    if (!active || !target) return;
    const context = target.getContext('2d');
    if (!context) return;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const pixelWidth = Math.round(width * ratio), pixelHeight = Math.round(height * ratio);
    if (target.width !== pixelWidth) target.width = pixelWidth;
    if (target.height !== pixelHeight) target.height = pixelHeight;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.fillStyle = '#090c19';
    context.fillRect(0, 0, width, height);
    for (const point of backgroundStars) {
      context.globalAlpha = point.opacity;
      context.fillStyle = '#c1d2f2';
      context.fillRect(point.x * width, point.y * height, point.size, point.size);
    }
    context.globalAlpha = 1;
    const core = project([0, 0, 0]);
    context.save();
    context.translate(core.x, core.y);
    context.scale(1, Math.max(.18, cosPitch));
    const radius = 24000 * scale;
    const glow = context.createRadialGradient(0, 0, 0, 0, 0, radius);
    glow.addColorStop(0, '#dfb88152');
    glow.addColorStop(.37, '#899ee22a');
    glow.addColorStop(1, '#161d4300');
    context.fillStyle = glow;
    context.fillRect(-radius, -radius, 2 * radius, 2 * radius);
    context.restore();
    for (const point of dust) {
      const p = project(point.position);
      if (p.x < 0 || p.x > width || p.y < 0 || p.y > height) continue;
      context.fillStyle = point.central ? '#ffe2b3' : point.tone < .76 ? '#8eaefa' : '#e7b5ff';
      context.globalAlpha = (point.central ? .15 : .1) + point.tone * .42;
      context.fillRect(p.x, p.y, point.size, point.size);
    }
    context.globalAlpha = 1;
  });

  function rotate(yaw: number, pitch: number) {
    setCamera(previous => ({
      ...previous, yaw: previous.yaw + yaw, pitch: clamp(previous.pitch + pitch, 0, 1.43),
    }));
  }

  function zoom(factor: number) {
    setCamera(previous => transformMap(previous, factor));
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget || event.ctrlKey || event.metaKey) return;
    const pan = arrowPan(event.key);
    if (pan) {
      if (rotating || event.shiftKey) rotate(-pan.x * 1.55, -pan.y * 1.22);
      else setCamera(previous => transformMap(previous, 1, undefined, pan));
    } else if (event.key === '+' || event.key === '=') zoom(1.2);
    else if (event.key === '-') zoom(1 / 1.2);
    else if (event.key === 'Home') setCamera(initialCamera);
    else return;
    event.preventDefault();
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    const marker = (event.target as HTMLElement).closest('button');
    if ((event.button !== 0 && event.button !== 2) || pointers.current.size >= 2) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (!marker) {
      event.currentTarget.setPointerCapture(event.pointerId);
      setDragging(true);
    }
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const point = pointers.current.get(event.pointerId);
    if (!point) return;
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) {
      const travel = Math.hypot(event.clientX - point.x, event.clientY - point.y);
      if (pointers.current.size === 1 && travel < 5) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      setDragging(true);
    }
    if (pointers.current.size === 2) {
      const other = [...pointers.current.entries()].find(([id]) => id !== event.pointerId)![1];
      const previous = Math.hypot(point.x - other.x, point.y - other.y);
      const next = Math.hypot(event.clientX - other.x, event.clientY - other.y);
      const from = mapPoint(event.currentTarget, (point.x + other.x) / 2, (point.y + other.y) / 2);
      const to = mapPoint(event.currentTarget, (event.clientX + other.x) / 2, (event.clientY + other.y) / 2);
      setCamera(previousCamera => transformMap(previousCamera, Math.max(1, next) / Math.max(1, previous), from, to));
    } else if (rotating || event.shiftKey || event.buttons === 2) {
      rotate((event.clientX - point.x) * .007, (event.clientY - point.y) * .006);
    } else {
      const pan = { x: (event.clientX - point.x) / width, y: (event.clientY - point.y) / height };
      setCamera(previous => transformMap(previous, 1, undefined, pan));
    }
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
  }

  function onPointerEnd(event: PointerEvent<HTMLDivElement>) {
    pointers.current.delete(event.pointerId);
    if (!pointers.current.size) setDragging(false);
  }

  const scaleDistance = 10 ** Math.floor(Math.log10(Math.min(90, width * .3) / scale));
  return (
    <div className="content galaxy-screen" hidden={!active}>
      <div className="galaxy-heading">
        <h1 data-page-heading tabIndex={-1}>은하 지도</h1>
        <p>{systems.length}개 항성계</p>
      </div>
      <div className="galaxy-layout">
        <section className="galaxy-map-panel" aria-label="은하 전경">
          <div ref={field} className={`galaxy-field${dragging ? ' dragging' : ''}`} tabIndex={0}
            role="group" aria-label="3D 은하 지도 조작" aria-describedby="galaxy-help"
            onContextMenu={event => event.preventDefault()} onKeyDown={onKeyDown} onPointerDown={onPointerDown} onPointerMove={onPointerMove}
            onPointerUp={onPointerEnd} onPointerCancel={onPointerEnd}
            onLostPointerCapture={event => { if (event.target === event.currentTarget) onPointerEnd(event); }}>
            <canvas ref={canvas} className="galaxy-canvas" aria-hidden="true" />
            <div className="galaxy-markers">
              {systems.map(system => {
                const point = project(system.position);
                if (point.x < 13 || point.x > width - 13 || point.y < 13 || point.y > height - 13) return null;
                return (
                  <button key={system.id} type="button" className="galaxy-marker"
                    aria-label={`${system.name} 항성계 선택`} aria-pressed={system === selected}
                    data-label-left={point.x > width - 85}
                    title={system.name} onClick={() => onSelect(system)}
                    style={{ left: point.x, top: point.y, '--star-color': spectralColor(system) } as CSSProperties}>
                    {(system === selected || system.id === 'orion') && <span aria-hidden="true">{system.name}</span>}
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
            <p id="galaxy-help">드래그로 {rotating ? '회전' : '위치 조절'} · 스크롤 또는 두 손가락으로 확대</p>
            <div className="controls" role="group" aria-label="은하 지도 조작">
              <button type="button" aria-label="은하 지도 축소" disabled={camera.zoom <= mapMinZoom} onClick={() => zoom(1 / 1.2)}>−</button>
              <button type="button" aria-label="은하 지도 확대" disabled={camera.zoom >= mapMaxZoom} onClick={() => zoom(1.2)}>+</button>
              <button type="button" className="map-rotate" aria-label="은하 지도 회전 모드" aria-pressed={rotating}
                onClick={() => setRotating(value => !value)}>회전</button>
              <button type="button" aria-label="은하 지도 초기화" onClick={() => setCamera(initialCamera)}>
                <span className="reset-icon" aria-hidden="true" />
              </button>
            </div>
          </div>
        </section>
        <aside className="galaxy-sidebar">
          <section className="galaxy-selection" aria-labelledby="galaxy-selection-title">
            <div className="galaxy-selection-heading">
              <span className="system-star" style={{ '--star-color': spectralColor(selected) } as CSSProperties} aria-hidden="true" />
              <div>
                <p className="planet-code">{selected.code}</p>
                <h2 id="galaxy-selection-title">{selected.name} 항성계</h2>
              </div>
            </div>
            <dl className="metrics">
              <div><dt>궤도 배치</dt><dd>{selected.architecture}</dd></div>
              <div><dt>중심 항성</dt><dd>{selected.star.type}</dd></div>
              <div><dt>행성</dt><dd>{selected.planets.length}개</dd></div>
              {orionDistance > 0 && <div><dt>오리온에서</dt><dd>{number.format(orionDistance)} 광년</dd></div>}
            </dl>
            <a className="galaxy-primary" href={systemHref(selected, 'orbits')}>궤도 지도 열기</a>
            <a className="details-link" href={systemHref(selected)}>행성 목록</a>
          </section>
          <section className="galaxy-directory" aria-labelledby="galaxy-directory-title">
            <h2 id="galaxy-directory-title">항성계 목록</h2>
            <input aria-label="항성계 검색" type="search" placeholder="이름, 코드, 궤도 배치 검색" value={query}
              onChange={event => setQuery(event.currentTarget.value)} />
            <ul className="galaxy-results">
              {matching.map(system => (
                <li key={system.id}>
                  <button type="button" aria-pressed={system === selected} onClick={() => onSelect(system)}>
                    <span>{system.name}<span className="system-architecture">{system.architecture}</span></span><small>{system.code}</small>
                  </button>
                </li>
              ))}
            </ul>
            {matching.length === 0 && <p role="status">일치하는 항성계가 없습니다.</p>}
          </section>
        </aside>
      </div>
    </div>
  );
}
