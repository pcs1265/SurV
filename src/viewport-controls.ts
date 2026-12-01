import { createSpaceRenderer } from './space-renderer';
import type { Vec3 } from './space-scene';
import { clamp, planetAppearance, planets, zoomBy, type Planet } from './planets';
import { auInSceneUnits, createStellarLight, earthRadiusKm, orbitPath, planetPosition, star } from './stellar-system';
import { approach, nearestAngle, smoothStep } from './camera-motion';

const startLongitude = .43;
const startLatitude = .21;
const verticalFov = 48;
const simulatedHoursPerSecond = .5;
const systemRadius = Math.max(...planets.map(({ orbit }) => orbit.semiMajorAxisAu * (1 + orbit.eccentricity))) * auInSceneUnits;

interface BodyLocation {
  id: string;
  name: string;
  position: Vec3;
  radius: number;
}

export interface SkyMarker {
  id: string;
  name: string;
  x: number;
  y: number;
  distanceAu: number;
}

export interface ObservationView {
  planet: Planet;
  overview: boolean;
}

function isOcculted(observer: Vec3, body: BodyLocation, locations: readonly BodyLocation[]) {
  const [x, y, z] = body.position;
  const direction = [x - observer[0], y - observer[1], z - observer[2]];
  const distance = Math.hypot(...direction);
  if (distance <= body.radius) return false;
  const [dx, dy, dz] = direction.map(value => value / distance);
  return locations.some(other => {
    if (other.id === body.id) return false;
    const [x, y, z] = other.position;
    const ox = x - observer[0], oy = y - observer[1], oz = z - observer[2];
    const along = ox * dx + oy * dy + oz * dz;
    return along > 0 && along < distance
      && Math.hypot(ox - dx * along, oy - dy * along, oz - dz * along) < other.radius;
  });
}

export function mountViewport(
  canvas: HTMLCanvasElement,
  input: HTMLDivElement,
  tracks: HTMLCanvasElement,
  onZoom: (zoom: number) => void,
  onMarkers: (markers: SkyMarker[]) => void,
  onViewChange: (view: ObservationView) => void,
) {
  const stage = input.parentElement!;
  const viewer = stage.parentElement!;
  const renderer = createSpaceRenderer(canvas);
  const listeners = new AbortController();
  const { signal } = listeners;
  const pointers = new Map<number, { x: number; y: number; type: string }>();
  const light = createStellarLight();
  const catalog = planets.map(planet => ({
    ...planet,
    radius: planet.radiusKm / earthRadiusKm,
    path: orbitPath(planet.orbit, 96),
  }));
  const centralStar = { id: 'star', name: star.name, position: light.position, radius: light.radius };
  const trackContext = tracks.getContext('2d');
  let pinch: { distance: number; zoom: number } | undefined;
  const camera = { longitude: startLongitude, latitude: startLatitude, zoom: 1 };
  const goal = { ...camera };
  const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
  type CatalogPlanet = typeof catalog[number];
  let selected: CatalogPlanet | undefined;
  let overview = false;
  let nextView: { planet: CatalogPlanet; overview: boolean } | undefined;
  let veil = 0;
  let playing = false;
  let contextLost = false;
  let previousTime: number | undefined;
  let previousFrame: number | undefined;
  let elapsedHours = 0;
  let frame = 0;
  let layoutDirty = true;
  let center: readonly [number, number] = [.5, .5];
  let focalLengthToScreenRadius = 1;
  let overviewDistance = systemRadius * 10;
  let layout = { width: 1, height: 1, left: 0, top: 0, stageWidth: 1, stageHeight: 1 };
  let tracksDirty = true;
  let lastMarkers: SkyMarker[] | undefined;

  renderer.setScene({
    planets: catalog.map(planet => ({
      id: planet.id, appearance: planetAppearance(planet), position: planetPosition(planet.orbit, 0),
      radius: planet.radius, spin: { ...planet.spin, referencePlane: planet.orbit },
    })),
    light,
  });

  function resize() {
    const viewport = canvas.getBoundingClientRect();
    const anchor = stage.getBoundingClientRect();
    const width = Math.max(1, viewport.width);
    const height = Math.max(1, viewport.height);
    renderer.resize(width, height);
    const screenRadius = Math.max(1, Math.min(anchor.width * .76, anchor.height * .79) / 2);
    const focalLength = height / (2 * Math.tan(verticalFov * Math.PI / 360));
    focalLengthToScreenRadius = focalLength / screenRadius;
    const x = anchor.left + anchor.width / 2 - viewport.left;
    const y = anchor.top + anchor.height / 2 - viewport.top;
    center = [x / width, y / height];
    const stageWidth = Math.max(1, anchor.width);
    const stageHeight = Math.max(1, anchor.height);
    layout = { width, height, left: anchor.left - viewport.left, top: anchor.top - viewport.top, stageWidth, stageHeight };
    overviewDistance = systemRadius * focalLength / (Math.min(stageWidth * .82, stageHeight * .78) / 2);
    tracksDirty = true;
  }

  function invalidate() {
    if (selected && !contextLost && !document.hidden && !frame) frame = requestAnimationFrame(draw);
  }

  function suspend() {
    cancelAnimationFrame(frame);
    frame = 0;
    previousTime = undefined;
    previousFrame = undefined;
  }

  function clearPointers() {
    const activePointers = [...pointers.keys()];
    pointers.clear();
    for (const id of activePointers) {
      if (input.hasPointerCapture(id)) input.releasePointerCapture(id);
    }
    pinch = undefined;
    input.classList.remove('dragging');
  }

  function showView(planet: CatalogPlanet, map: boolean) {
    const changedPlanet = selected !== planet;
    selected = planet;
    overview = map;
    clearPointers();
    if (changedPlanet) {
      goal.longitude = startLongitude;
      goal.latitude = startLatitude;
      updateZoom(1);
      Object.assign(camera, goal);
    }
    tracksDirty = true;
    lastMarkers = undefined;
    onViewChange({ planet, overview });
  }

  function setVeil(value: number) {
    if (veil === value) return;
    veil = value;
    const reveal = String(1 - smoothStep(veil));
    canvas.style.opacity = reveal;
    viewer.style.setProperty('--view-reveal', reveal);
    tracksDirty = true;
  }

  function finishTransition() {
    if (nextView) {
      const request = nextView;
      nextView = undefined;
      showView(request.planet, request.overview);
    }
    setVeil(0);
  }

  function advanceCamera(delta: number) {
    if (motionPreference.matches) {
      finishTransition();
      Object.assign(camera, goal);
      return;
    }
    if (nextView) {
      setVeil(Math.min(1, veil + delta / 150));
      if (veil === 1) {
        const request = nextView;
        nextView = undefined;
        showView(request.planet, request.overview);
      }
    } else if (veil > 0) {
      setVeil(Math.max(0, veil - delta / 260));
    }
    camera.longitude = approach(camera.longitude, goal.longitude, delta);
    camera.latitude = approach(camera.latitude, goal.latitude, delta);
    camera.zoom = approach(camera.zoom, goal.zoom, delta);
  }

  function draw(timestamp: number) {
    frame = 0;
    if (!selected) return;
    if (playing && previousTime !== undefined) {
      elapsedHours += (timestamp - previousTime) * simulatedHoursPerSecond / 1000;
    }
    previousTime = playing ? timestamp : undefined;
    const delta = Math.min(65, timestamp - (previousFrame ?? timestamp - 1000 / 60));
    previousFrame = timestamp;
    advanceCamera(delta);
    if (layoutDirty) {
      resize();
      layoutDirty = false;
    }
    const locations: BodyLocation[] = catalog.map(planet => ({
      id: planet.id, name: planet.name, radius: planet.radius, position: planetPosition(planet.orbit, elapsedHours),
    }));
    for (const body of locations) renderer.setPlanetPosition(body.id, body.position);
    const focus = locations[catalog.indexOf(selected)].position;
    const target = overview ? light.position : focus;
    // The tangent ray to a sphere determines its apparent radius at a fixed field of view.
    const transition = smoothStep(veil);
    const distance = selected.radius * Math.hypot(1, focalLengthToScreenRadius / camera.zoom) * (1 + transition * .2);
    const horizontal = distance * Math.cos(camera.latitude);
    const mapDistance = overviewDistance * (1 + transition * .12);
    const position: Vec3 = overview ? [0, mapDistance * .98, mapDistance * .199] : [
      focus[0] - horizontal * Math.sin(camera.longitude),
      focus[1] - distance * Math.sin(camera.latitude),
      focus[2] + horizontal * Math.cos(camera.longitude),
    ];
    renderer.draw({
      projection: 'perspective', verticalFov, center, target, position,
      near: overview ? mapDistance * .25 : .1 * selected.radius,
      far: (overview ? mapDistance : distance) + systemRadius * 2,
      // Fixed for each observation so changes in orbital distance still affect brightness.
      exposure: overview ? 1 : Math.max(1, selected.orbit.semiMajorAxisAu ** 1.65),
    }, elapsedHours);
    if (overview && tracksDirty) drawTracks(selected.id);
    drawMarkers([...locations, centralStar], selected.id, position, focus);
    if (playing || nextView || veil > 0 || camera.longitude !== goal.longitude
      || camera.latitude !== goal.latitude || camera.zoom !== goal.zoom) invalidate();
    else previousFrame = undefined;
  }

  function projectToStage(position: Vec3) {
    const point = renderer.project(position);
    return point && { x: point.x * layout.width - layout.left, y: point.y * layout.height - layout.top };
  }

  function drawTracks(selectedId: string) {
    tracksDirty = false;
    if (!trackContext) return;
    const scale = Math.min(window.devicePixelRatio || 1, 2);
    tracks.width = Math.round(layout.stageWidth * scale);
    tracks.height = Math.round(layout.stageHeight * scale);
    trackContext.setTransform(scale, 0, 0, scale, 0, 0);
    for (const planet of catalog) {
      trackContext.beginPath();
      for (const position of planet.path) {
        const point = projectToStage(position);
        if (point) trackContext.lineTo(point.x, point.y);
      }
      trackContext.closePath();
      trackContext.strokeStyle = planet.id === selectedId ? '#cafa897a' : '#879bce59';
      trackContext.stroke();
    }
  }

  function drawMarkers(locations: BodyLocation[], selectedId: string, observer: Vec3, focus: Vec3) {
    const markers: SkyMarker[] = [];
    for (const body of locations) {
      if (!overview && body.id === selectedId) continue;
      const point = projectToStage(body.position);
      if (!point || point.x < 6 || point.x > layout.stageWidth - 6 || point.y < 12 || point.y > layout.stageHeight - 12) continue;
      if (!overview && isOcculted(observer, body, locations)) continue;
      const distanceAu = Math.hypot(body.position[0] - focus[0], body.position[1] - focus[1], body.position[2] - focus[2]) / auInSceneUnits;
      markers.push({
        id: body.id, name: body.name, distanceAu: Math.round(distanceAu * 100) / 100,
        x: Math.round(point.x * 4) / (layout.stageWidth * 4),
        y: Math.round(point.y * 4) / (layout.stageHeight * 4),
      });
    }
    if (lastMarkers?.length === markers.length && markers.every((marker, index) => {
      const previous = lastMarkers?.[index];
      return previous?.id === marker.id && previous.x === marker.x && previous.y === marker.y
        && previous.distanceAu === marker.distanceAu;
    })) return;
    lastMarkers = markers;
    onMarkers(markers);
  }

  function updateZoom(next: number, direct = false) {
    if (direct) camera.zoom = next;
    if (goal.zoom !== next) {
      goal.zoom = next;
      onZoom(next);
    }
    invalidate();
  }

  function reset() {
    goal.longitude = nearestAngle(camera.longitude, startLongitude);
    goal.latitude = startLatitude;
    updateZoom(1);
  }

  function pinchDistance() {
    const [first, second] = pointers.values();
    return Math.max(1, Math.hypot(first.x - second.x, first.y - second.y));
  }

  input.addEventListener('wheel', event => {
    if (overview || nextView || event.ctrlKey || !event.deltaY) return;
    const next = zoomBy(goal.zoom, event.deltaY > 0 ? -.05 : .05);
    if (next === goal.zoom) return;
    event.preventDefault();
    updateZoom(next);
  }, { passive: false, signal });

  input.addEventListener('pointerdown', event => {
    if (overview || nextView || pointers.size >= 2 || event.button !== 0) return;
    const existing = pointers.values().next().value;
    if (existing && (event.pointerType !== 'touch' || existing.type !== 'touch')) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY, type: event.pointerType });
    input.setPointerCapture(event.pointerId);
    if (pointers.size === 2) {
      pinch = { distance: pinchDistance(), zoom: camera.zoom };
      updateZoom(Math.round(camera.zoom * 100) / 100);
    } else {
      goal.longitude = camera.longitude;
      goal.latitude = camera.latitude;
    }
    input.classList.add('dragging');
  }, { signal });

  input.addEventListener('pointermove', event => {
    const point = pointers.get(event.pointerId);
    if (!point) return;
    const dx = event.clientX - point.x;
    const dy = event.clientY - point.y;
    point.x = event.clientX;
    point.y = event.clientY;
    if (pinch) {
      updateZoom(zoomBy(0, pinch.zoom * pinchDistance() / pinch.distance), true);
      return;
    }
    const sensitivity = 3 / Math.max(1, Math.min(input.clientWidth, input.clientHeight));
    goal.longitude = camera.longitude += dx * sensitivity;
    goal.latitude = camera.latitude = clamp(camera.latitude - dy * sensitivity, -1.45, 1.45);
    invalidate();
  }, { signal });

  function releasePointer(event: PointerEvent) {
    if (!pointers.delete(event.pointerId)) return;
    pinch = undefined;
    if (pointers.size) return;
    input.classList.remove('dragging');
  }

  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
    input.addEventListener(event, releasePointer, { signal });
  }

  input.addEventListener('keydown', event => {
    if (overview || nextView) return;
    switch (event.key) {
      case 'ArrowLeft': goal.longitude -= .16; break;
      case 'ArrowRight': goal.longitude += .16; break;
      case 'ArrowUp': goal.latitude = clamp(goal.latitude - .16, -1.45, 1.45); break;
      case 'ArrowDown': goal.latitude = clamp(goal.latitude + .16, -1.45, 1.45); break;
      default: return;
    }
    event.preventDefault();
    invalidate();
  }, { signal });

  canvas.addEventListener('webglcontextlost', () => {
    contextLost = true;
    suspend();
    finishTransition();
  }, { signal });
  canvas.addEventListener('webglcontextrestored', () => {
    contextLost = false;
    invalidate();
  }, { signal });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      suspend();
      finishTransition();
    } else invalidate();
  }, { signal });
  motionPreference.addEventListener('change', invalidate, { signal });
  function updateLayout() {
    layoutDirty = true;
    invalidate();
  }
  const observer = new ResizeObserver(updateLayout);
  observer.observe(canvas);
  observer.observe(stage);
  window.addEventListener('resize', updateLayout, { passive: true, signal });
  window.addEventListener('scroll', updateLayout, { passive: true, signal });

  return {
    requestView(planet: Planet, map: boolean) {
      const entry = catalog.find(candidate => candidate.id === planet.id);
      if (!entry) return;
      if (selected === entry && overview === map) {
        const canceling = Boolean(nextView);
        nextView = undefined;
        if (!canceling && !map) reset();
      } else {
        nextView = { planet: entry, overview: map };
        clearPointers();
        if (!selected || contextLost || document.hidden || motionPreference.matches) finishTransition();
      }
      invalidate();
    },
    setPlaying(next: boolean) {
      if (playing === next) return;
      playing = next;
      previousTime = undefined;
      invalidate();
    },
    adjustZoom(amount: number) {
      if (!nextView) updateZoom(zoomBy(goal.zoom, amount));
    },
    reset,
    dispose() {
      listeners.abort();
      observer.disconnect();
      suspend();
      setVeil(0);
      renderer.dispose();
    },
  };
}
