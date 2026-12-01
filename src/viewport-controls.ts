import { createSpaceRenderer } from './space-renderer';
import type { Vec3 } from './space-scene';
import { clamp, planetAppearance, planets, zoomBy, type Planet } from './planets';
import { auInSceneUnits, createStellarLight, earthRadiusKm, orbitPath, planetPosition, star } from './stellar-system';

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
) {
  const stage = input.parentElement!;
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
  let longitude = startLongitude;
  let latitude = startLatitude;
  let zoom = 1;
  let selected: typeof catalog[number] | undefined;
  let overview = false;
  let playing = false;
  let contextLost = false;
  let previousTime: number | undefined;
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
  }

  function draw(timestamp: number) {
    frame = 0;
    if (!selected) return;
    if (playing && previousTime !== undefined) {
      elapsedHours += (timestamp - previousTime) * simulatedHoursPerSecond / 1000;
    }
    previousTime = playing ? timestamp : undefined;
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
    const distance = selected.radius * Math.hypot(1, focalLengthToScreenRadius / zoom);
    const horizontal = distance * Math.cos(latitude);
    const position: Vec3 = overview ? [0, overviewDistance * .98, overviewDistance * .199] : [
      focus[0] - horizontal * Math.sin(longitude),
      focus[1] - distance * Math.sin(latitude),
      focus[2] + horizontal * Math.cos(longitude),
    ];
    renderer.draw({
      projection: 'perspective', verticalFov, center, target, position,
      near: overview ? overviewDistance * .25 : .1 * selected.radius,
      far: (overview ? overviewDistance : distance) + systemRadius * 2,
      // Fixed for each observation so changes in orbital distance still affect brightness.
      exposure: overview ? 1 : Math.max(1, selected.orbit.semiMajorAxisAu ** 1.65),
    }, elapsedHours);
    if (overview && tracksDirty) drawTracks(selected.id);
    drawMarkers([...locations, centralStar], selected.id, position, focus);
    if (playing) invalidate();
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

  function updateZoom(next: number) {
    if (zoom === next) return;
    zoom = next;
    onZoom(zoom);
    invalidate();
  }

  function reset() {
    longitude = startLongitude;
    latitude = startLatitude;
    updateZoom(1);
    invalidate();
  }

  function pinchDistance() {
    const [first, second] = pointers.values();
    return Math.max(1, Math.hypot(first.x - second.x, first.y - second.y));
  }

  input.addEventListener('wheel', event => {
    if (overview || event.ctrlKey || !event.deltaY) return;
    const next = zoomBy(zoom, event.deltaY > 0 ? -.05 : .05);
    if (next === zoom) return;
    event.preventDefault();
    updateZoom(next);
  }, { passive: false, signal });

  input.addEventListener('pointerdown', event => {
    if (overview || pointers.size >= 2 || event.button !== 0) return;
    const existing = pointers.values().next().value;
    if (existing && (event.pointerType !== 'touch' || existing.type !== 'touch')) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY, type: event.pointerType });
    input.setPointerCapture(event.pointerId);
    if (pointers.size === 2) pinch = { distance: pinchDistance(), zoom };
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
      updateZoom(zoomBy(0, pinch.zoom * pinchDistance() / pinch.distance));
      return;
    }
    const sensitivity = 3 / Math.max(1, Math.min(input.clientWidth, input.clientHeight));
    longitude += dx * sensitivity;
    latitude = clamp(latitude - dy * sensitivity, -1.45, 1.45);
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
    if (overview) return;
    switch (event.key) {
      case 'ArrowLeft': longitude -= .16; break;
      case 'ArrowRight': longitude += .16; break;
      case 'ArrowUp': latitude = clamp(latitude - .16, -1.45, 1.45); break;
      case 'ArrowDown': latitude = clamp(latitude + .16, -1.45, 1.45); break;
      default: return;
    }
    event.preventDefault();
    invalidate();
  }, { signal });

  canvas.addEventListener('webglcontextlost', () => {
    contextLost = true;
    suspend();
  }, { signal });
  canvas.addEventListener('webglcontextrestored', () => {
    contextLost = false;
    invalidate();
  }, { signal });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) suspend();
    else invalidate();
  }, { signal });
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
    setPlanet(planet: Planet) {
      selected = catalog.find(entry => entry.id === planet.id);
      tracksDirty = true;
      lastMarkers = undefined;
      reset();
    },
    setOverview(next: boolean) {
      if (overview === next) return;
      overview = next;
      tracksDirty = true;
      lastMarkers = undefined;
      pointers.clear();
      pinch = undefined;
      input.classList.remove('dragging');
      invalidate();
    },
    setPlaying(next: boolean) {
      if (playing === next) return;
      playing = next;
      previousTime = undefined;
      invalidate();
    },
    adjustZoom(amount: number) {
      updateZoom(zoomBy(zoom, amount));
    },
    reset,
    dispose() {
      listeners.abort();
      observer.disconnect();
      suspend();
      renderer.dispose();
    },
  };
}
