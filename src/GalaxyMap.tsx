import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type Ref, type RefObject } from 'react';
import { layoutMarkerLabels, type MarkerLabelElement } from './marker-layout';
import { galaxyRadius, systems, type StarSystem } from './galaxy';
import type { CameraStatus } from './ExplorerHud';
import { clamp } from './planets';
import { approachMap, cameraBlend, cameraEasing, nearestAngle, orbitLatitudeLimit, orbitSensitivity, orbitStep, smoothStep } from './camera-motion';
import { arrowPan, mapMaxZoom, mapMinZoom, mapPinch, mapPoint, mapWheelFactor, zoomStep } from './map-motion';
import { createGalaxyFrame, fitGalaxyFrame, galaxyOrbitDistance, galaxyProjection, galaxyScale, moveGalaxyCamera, type GalaxyControls, type GalaxyFrame } from './galaxy-camera';
import type { GalaxyFlightFrame, SpaceRenderer } from './space-renderer';

const initialCamera: GalaxyControls = { longitude: .24, latitude: .98, zoom: 1.04, pivot: [0, 0, 0] };
// Stable landmarks around the outer disk, independent of the camera pose.
const landmarks = new Map<number, StarSystem>();
for (const system of systems) {
  const [x, , z] = system.position;
  if (system.blackHole || Math.hypot(x, z) < galaxyRadius * .6) continue;
  const quadrant = (x < 0 ? 1 : 0) + (z < 0 ? 2 : 0);
  if (system.luminosity > (landmarks.get(quadrant)?.luminosity ?? 0)) landmarks.set(quadrant, system);
}
const outerStars = new Set(landmarks.values());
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
  showFlightFrame: (frame: GalaxyFlightFrame) => void;
  selectSystem: (system: StarSystem) => void;
  zoom: (direction: -1 | 1) => void;
  reset: () => void;
}

export function GalaxyMap({ ref, viewportCanvas, active, pending, selected, onSelect, renderer, travelling, onCameraStatus }: {
  ref: Ref<GalaxyMapControls>;
  viewportCanvas: RefObject<HTMLCanvasElement | null>;
  onCameraStatus: (status: GalaxyCameraStatus) => void;
  active: boolean;
  pending: boolean;
  selected: StarSystem;
  onSelect: (system: StarSystem) => void;
  renderer?: SpaceRenderer;
  travelling: boolean;
}) {
  const field = useRef<HTMLDivElement>(null);
  const markerLayer = useRef<HTMLDivElement>(null);
  const flightPoseReady = useRef(false);
  const pointers = useRef(new Map<number, { x: number; y: number; type: string; pan: boolean; dragging: boolean }>());
  const pinch = useRef<ReturnType<typeof mapPinch> | null>(null);
  // Camera animation is an imperative frame stream, not React state.
  // React owns marker content and interaction state, not their per-frame pose.
  const currentCamera = useRef(initialCamera);
  const goal = useRef(initialCamera);
  const updateFrame = useRef<(camera: GalaxyControls, settled: boolean) => void>(() => {});
  const lastHud = useRef<{ time: number; status: GalaxyCameraStatus }>(undefined);
  const reframe = useRef<{ start: GalaxyControls; blend: ReturnType<typeof cameraEasing> }>(undefined);
  const wake = useRef<() => void>(undefined);
  const [dragging, setDragging] = useState(false);
  const [bounds, setBounds] = useState({ width: 1, height: 1 });
  const { width, height } = bounds;
  const moveCamera = useCallback((update: (previous: GalaxyControls) => GalaxyControls, duration?: number) => {
    goal.current = update(goal.current);
    reframe.current = duration ? { start: currentCamera.current, blend: cameraEasing(duration) } : undefined;
    wake.current?.();
  }, []);

  useLayoutEffect(() => {
    if (!active || travelling) {
      goal.current = currentCamera.current;
      reframe.current = undefined;
      return;
    }
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
    const overviewDistance = galaxyOrbitDistance(width, height, 1);
    let frame = 0;
    let previous: number | undefined;
    function schedule() {
      if (!frame && !document.hidden && currentCamera.current !== goal.current) frame = requestAnimationFrame(advance);
    }
    function advance(timestamp: number) {
      frame = 0;
      const elapsed = timestamp - (previous ?? timestamp - 1000 / 60);
      const transition = reframe.current;
      const blend = preference.matches ? 1 : transition?.blend(elapsed) ?? cameraBlend(elapsed);
      const next = approachMap(transition?.start ?? currentCamera.current, goal.current, blend, overviewDistance);
      currentCamera.current = next;
      updateFrame.current(next, next === goal.current);
      if (next === goal.current) reframe.current = undefined;
      previous = next === goal.current ? undefined : timestamp;
      schedule();
    }
    wake.current = schedule;
    schedule();
    preference.addEventListener('change', schedule);
    document.addEventListener('visibilitychange', schedule);
    return () => {
      wake.current = undefined;
      cancelAnimationFrame(frame);
      preference.removeEventListener('change', schedule);
      document.removeEventListener('visibilitychange', schedule);
    };
  }, [active, height, travelling, width]);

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
      if (element.closest('[inert]') || pointers.current.size || event.ctrlKey || !event.deltaY) return;
      event.preventDefault();
      const anchor = mapPoint(element, event.clientX, event.clientY);
      const factor = mapWheelFactor(event, element.clientHeight);
      moveCamera(previous => moveGalaxyCamera(previous, element.clientWidth, element.clientHeight, factor, anchor));
    };
    const observer = new ResizeObserver(size);
    const release = (event: globalThis.PointerEvent) => {
      if (!pointers.current.has(event.pointerId)) return;
      if (event.type !== 'pointerup' || !pinch.current) {
        clearPointers(element);
        return;
      }
      pointers.current.delete(event.pointerId);
      pinch.current = null;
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
  }, [active, moveCamera]);

  const wideMap = width >= 900 && height >= 560;
  const markerButtons = useMemo(() => systems.map(system => (
    <button key={system.id} type="button" className="galaxy-marker" hidden data-black-hole={Boolean(system.blackHole)}
      aria-label={`${system.name}${system.blackHole ? '' : ' 항성계'} 선택`} aria-pressed={system === selected}
      title={system.name} onClick={() => onSelect(system)}
      style={{ '--star-color': spectralColor(system) } as CSSProperties}>
      {(system === selected || system.id === 'orion' || system.blackHole || (wideMap && outerStars.has(system))) && (
        <span className="marker-callout" aria-hidden="true">{system.name}</span>
      )}
    </button>
  )), [onSelect, selected, wideMap]);

  const renderMarkers = useCallback((frame: GalaxyFrame, flight?: GalaxyFlightFrame) => {
    const layer = markerLayer.current;
    if (!layer) return;
    flightPoseReady.current = Boolean(flight);
    layer.hidden = false;
    const { width, height } = frame;
    const project = galaxyProjection(frame);
    const labels: MarkerLabelElement[] = [];
    const opacity = flight ? 1 - smoothStep(clamp((flight.progress - .12) / .48, 0, 1)) : 1;
    layer.style.setProperty('--galaxy-marker-opacity', String(opacity));
    for (const [index, system] of systems.entries()) {
      const button = layer.children[index] as HTMLButtonElement | undefined;
      if (!button) continue;
      const destination = flight?.system === system;
      const marker = destination ? flight.marker : undefined;
      const point = destination ? marker : project(system.position);
      // Keep the complete 26px map control inside the interactive area.
      // The inert destination dot may cross the edge during flight.
      const margin = destination ? 0 : 13;
      const onScreen = point && point.x >= margin && point.x <= width - margin
        && point.y >= margin && point.y <= height - margin
        && (marker ? marker.opacity > 0 : opacity > 0);
      if (button.hidden === Boolean(onScreen)) button.hidden = !onScreen;
      button.toggleAttribute('data-flight-destination', destination);
      if (marker) {
        button.style.setProperty('--flight-dot-opacity', String(marker.opacity));
        button.style.setProperty('--flight-ring-opacity', String(marker.opacity * marker.ringOpacity));
      }
      if (!onScreen) continue;
      const transform = `translate(${point.x}px, ${point.y}px) translate(-50%, -50%)`;
      if (button.style.transform !== transform) button.style.transform = transform;
      const element = button.querySelector<HTMLElement>('span');
      if (element && opacity > 0) labels.push({ id: system.id, x: point.x, y: point.y, element,
        anchorOffset: 13, preferLeft: point.x > width - 110,
        // Keep persistent labels in place when selecting a system adds a temporary label.
        priority: system.blackHole ? 4 : system.id === 'orion' ? 3 : wideMap && outerStars.has(system) ? 2 : 1 });
    }
    layoutMarkerLabels(labels, width, height);
  }, [wideMap]);

  // The first renderer callback may precede the React flight commit.
  // Never overlay the old map pose while awaiting a flight sample.
  useLayoutEffect(() => {
    if (!active || !travelling) flightPoseReady.current = false;
    if (markerLayer.current) markerLayer.current.hidden = travelling && !flightPoseReady.current;
  }, [active, travelling]);

  // Selection can add a label at the current camera pose.
  useLayoutEffect(() => {
    function renderCamera(camera: GalaxyControls, settled: boolean) {
      if (!active || width <= 1 || height <= 1) return;
      const galaxyFrame = createGalaxyFrame(camera, width, height);
      const viewport = viewportCanvas.current?.getBoundingClientRect();
      const stage = field.current?.getBoundingClientRect();
      if (renderer && viewport?.width && viewport.height && stage) {
        const frame = fitGalaxyFrame(galaxyFrame, viewport.width, viewport.height);
        renderer.setGalaxy({
          ...frame,
          center: [(stage.left - viewport.left + width / 2) / viewport.width,
            (stage.top - viewport.top + height / 2) / viewport.height],
        });
      }
      if (!travelling) renderMarkers(galaxyFrame);
      // The GPU and markers receive every pose. The noncritical scale HUD
      // need not trigger an App-wide React render on every animation frame.
      const scale = galaxyScale(galaxyFrame, camera.pivot);
      const maxScaleDistance = Math.min(90, width * .3) / scale;
      const magnitude = 10 ** Math.floor(Math.log10(maxScaleDistance));
      const distance = ([5, 2, 1].find(step => step * magnitude <= maxScaleDistance) ?? 1) * magnitude;
      const status = {
        enabled: true, atMin: goal.current.zoom <= mapMinZoom, atMax: goal.current.zoom >= mapMaxZoom,
        scale: { width: distance * scale, label: `${number.format(distance)} 광년` },
      };
      const now = performance.now(), previous = lastHud.current;
      const changed = !previous || previous.status.atMin !== status.atMin || previous.status.atMax !== status.atMax
        || previous.status.scale?.label !== status.scale.label;
      const widthChanged = previous?.status.scale?.width !== status.scale.width;
      if (changed || (widthChanged && (settled || now - (previous?.time ?? -Infinity) >= 100))) {
        lastHud.current = { time: now, status };
        onCameraStatus(status);
      }
    }
    updateFrame.current = renderCamera;
    renderCamera(currentCamera.current, true);
    return () => { updateFrame.current = () => {}; };
  }, [active, height, renderer, renderMarkers, selected, travelling, viewportCanvas, width, onCameraStatus]);

  function rotate(longitude: number, latitude: number) {
    moveCamera(previous => ({
      ...previous, longitude: previous.longitude + longitude,
      latitude: clamp(previous.latitude + latitude, -orbitLatitudeLimit, orbitLatitudeLimit),
    }));
  }

  function zoom(factor: number) {
    moveCamera(previous => moveGalaxyCamera(previous, width, height, factor));
  }

  function reset() {
    if (field.current) clearPointers(field.current);
    moveCamera(() => ({ ...initialCamera, longitude: nearestAngle(currentCamera.current.longitude, initialCamera.longitude) }), 420);
  }

  function grabCamera() {
    moveCamera(() => currentCamera.current);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget || pointers.current.size || event.ctrlKey || event.metaKey) return;
    const direction = arrowPan(event.key, event.shiftKey ? undefined : orbitStep);
    if (direction) {
      if (event.shiftKey) moveCamera(previous => moveGalaxyCamera(previous, width, height, 1, undefined, direction));
      else rotate(-direction.x, direction.y);
    } else if (event.key === '+' || event.key === '=') zoom(zoomStep);
    else if (event.key === '-') zoom(1 / zoomStep);
    else if (event.key === 'Home') reset();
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
      if (!existing?.dragging) grabCamera();
      pinch.current = mapPinch(event.currentTarget, pointers.current.values());
      for (const [id, point] of pointers.current) {
        point.dragging = true;
        event.currentTarget.setPointerCapture(id);
      }
      setDragging(true);
    } else if (dragging) {
      grabCamera();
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
      grabCamera();
    }
    const dx = event.clientX - point.x, dy = event.clientY - point.y;
    point.x = event.clientX;
    point.y = event.clientY;
    const previousPinch = pinch.current;
    if (previousPinch) {
      const next = mapPinch(event.currentTarget, pointers.current.values());
      moveCamera(previous => moveGalaxyCamera(previous, width, height, next.distance / previousPinch.distance, previousPinch.midpoint, next.midpoint));
      pinch.current = next;
    } else if (point.pan) {
      const pan = { x: dx / width, y: dy / height };
      moveCamera(previous => moveGalaxyCamera(previous, width, height, 1, undefined, pan));
    } else {
      const sensitivity = orbitSensitivity(width, height);
      rotate(dx * sensitivity, dy * sensitivity);
    }
  }

  useImperativeHandle(ref, () => ({
    showFlightFrame(frame) {
      renderMarkers(frame.sky, frame);
    },
    selectSystem(system) {
      const point = galaxyProjection(createGalaxyFrame(currentCamera.current, width, height))(system.position);
      if (!point || point.x < width * .15 || point.x > width * .85 || point.y < height * .18 || point.y > height * .75) {
        moveCamera(previous => ({ ...previous, pivot: system.position }), 390);
      }
      onSelect(system);
    },
    zoom: direction => zoom(zoomStep ** direction),
    reset,
  }));

  return (
    <div className="galaxy-screen" hidden={!active} data-pending={pending && !travelling} inert={pending || travelling}>
      <div ref={field} className={`galaxy-field${dragging ? ' dragging' : ''}`} tabIndex={0}
        role="group" aria-label="3D 은하 지도 조작" aria-describedby="explorer-help"
        onContextMenu={event => event.preventDefault()} onKeyDown={onKeyDown} onPointerDown={onPointerDown} onPointerMove={onPointerMove}
        onLostPointerCapture={event => {
          if (event.target === event.currentTarget && pointers.current.has(event.pointerId)) clearPointers(event.currentTarget);
        }}>
        <div ref={markerLayer} className="galaxy-markers">
          {active && markerButtons}
        </div>
      </div>
    </div>
  );
}
