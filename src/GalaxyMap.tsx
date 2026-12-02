import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type Ref, type RefObject } from 'react';
import { systems, type StarSystem } from './galaxy';
import type { CameraStatus } from './ExplorerHud';
import { clamp } from './planets';
import { orbitLatitudeLimit, orbitSensitivity, orbitStep } from './camera-motion';
import { arrowPan, mapMaxZoom, mapMinZoom, mapPinch, mapPoint, mapWheelFactor } from './map-motion';
import { createGalaxyFrame, fitGalaxyFrame, galaxyProjection, galaxyScale, moveGalaxyCamera, type GalaxyControls } from './galaxy-camera';
import type { SpaceRenderer } from './space-renderer';
import type { createGalaxyFallback } from './galaxy-fallback';

const initialCamera: GalaxyControls = { longitude: .24, latitude: .88, zoom: 1, pivot: [0, 0, 0] };
const number = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 0 });
export function spectralColor(system: StarSystem) {
  if (system.blackHole) return '#ffb36e';
  const temperature = system.star.temperatureK;
  return temperature < 4000 ? '#ffa28a' : temperature < 5200 ? '#ffd099' : temperature < 6100 ? '#fff1c9' : '#cbdcff';
}

export interface GalaxyCameraStatus extends CameraStatus {
  scale?: { width: number; label: string };
}

export interface GalaxyMapControls {
  selectSystem: (system: StarSystem) => void;
  zoom: (direction: -1 | 1) => void;
  reset: () => void;
}

export function GalaxyMap({ ref, viewportCanvas, active, pending, selected, onSelect, renderer, showFallback, travelling, onCameraStatus }: {
  ref: Ref<GalaxyMapControls>;
  viewportCanvas: RefObject<HTMLCanvasElement | null>;
  onCameraStatus: (status: GalaxyCameraStatus) => void;
  active: boolean;
  pending: boolean;
  selected: StarSystem;
  onSelect: (system: StarSystem) => void;
  renderer?: SpaceRenderer;
  showFallback: boolean;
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
    const viewport = viewportCanvas.current?.getBoundingClientRect();
    const stage = field.current?.getBoundingClientRect();
    if (!renderer || !viewport?.width || !viewport.height || !stage) return;
    const frame = fitGalaxyFrame(galaxyFrame, viewport.width, viewport.height);
    renderer.setGalaxy({
      ...frame,
      center: [(stage.left - viewport.left + width / 2) / viewport.width,
        (stage.top - viewport.top + height / 2) / viewport.height],
    });
  }, [active, galaxyFrame, height, renderer, viewportCanvas, width]);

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
    if (!showFallback) {
      fallback.current = undefined;
      return;
    }
    if (!active || width <= 1 || height <= 1) return;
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
  }, [active, galaxyFrame, height, project, showFallback, width]);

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

  useImperativeHandle(ref, () => ({
    selectSystem(system) {
      const point = project(system.position);
      if (!point || point.x < width * .15 || point.x > width * .85 || point.y < height * .18 || point.y > height * .75) {
        setCamera(previous => ({ ...previous, pivot: system.position }));
      }
      onSelect(system);
    },
    zoom: direction => zoom(1.2 ** direction),
    reset: () => setCamera(initialCamera),
  }));

  const maxScaleDistance = Math.min(90, width * .3) / scale;
  const scaleMagnitude = 10 ** Math.floor(Math.log10(maxScaleDistance));
  const scaleDistance = ([5, 2, 1].find(step => step * scaleMagnitude <= maxScaleDistance) ?? 1) * scaleMagnitude;
  useLayoutEffect(() => {
    if (!active) return;
    onCameraStatus({
      enabled: true, atMin: camera.zoom <= mapMinZoom, atMax: camera.zoom >= mapMaxZoom,
      scale: { width: scaleDistance * scale, label: `${number.format(scaleDistance)} 광년` },
    });
  }, [active, camera.zoom, onCameraStatus, scale, scaleDistance]);

  return (
    <div className="galaxy-screen" hidden={!active} data-pending={pending} inert={pending || travelling}>
      <div ref={field} className={`galaxy-field${dragging ? ' dragging' : ''}`} tabIndex={0}
        inert={travelling} role="group" aria-label="3D 은하 지도 조작" aria-describedby="explorer-help"
        onContextMenu={event => event.preventDefault()} onKeyDown={onKeyDown} onPointerDown={onPointerDown} onPointerMove={onPointerMove}
        onLostPointerCapture={event => {
          if (event.target === event.currentTarget && pointers.current.has(event.pointerId)) clearPointers(event.currentTarget);
        }}>
        {showFallback && <canvas ref={canvas} className="galaxy-canvas" aria-hidden="true" />}
        <div ref={markerLayer} className="galaxy-markers" hidden={travelling}>
          {active && !travelling && markerButtons}
        </div>
      </div>
    </div>
  );
}
