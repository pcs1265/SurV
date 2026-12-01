import { createSpaceRenderer } from './space-renderer';
import type { Vec3 } from './space-scene';
import { clamp, planetAppearance, planets, zoomBy, type Planet } from './planets';
import { auInSceneUnits, createStellarLight, earthRadiusKm, orbitPath, planetPosition, star } from './stellar-system';
import { approach, nearestAngle } from './camera-motion';
import { createCameraFlight, type FlightPose } from './camera-flight';

const startLongitude = .43;
const startLatitude = .21;
const defaultPlanetView = { longitude: startLongitude, latitude: startLatitude, zoom: 1 };
const defaultMapView = { longitude: .36, latitude: .73, zoom: 1 };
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
  onZoom: (zoom: number) => void,
  onMarkers: (markers: SkyMarker[]) => void,
  onViewChange: (view: ObservationView) => void,
  onFlightChange: (view: ObservationView | null) => void,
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
  }));
  const centralStar = { id: 'star', name: star.name, position: light.position, radius: light.radius };
  let pinch: { distance: number; zoom: number } | undefined;
  const planetCamera = { ...defaultPlanetView };
  const planetGoal = { ...planetCamera };
  const mapCamera = { ...defaultMapView };
  const mapGoal = { ...mapCamera };
  let camera = planetCamera;
  let goal = planetGoal;
  const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
  type CatalogPlanet = typeof catalog[number];
  let selected: CatalogPlanet | undefined;
  let overview = false;
  let nextView: { planet: CatalogPlanet; overview: boolean } | undefined;
  let flight: {
    sample: ReturnType<typeof createCameraFlight>;
    origin?: { planet: CatalogPlanet; center: Vec3 };
    elapsed: number;
    duration: number;
  } | undefined;
  let lastPose: FlightPose | undefined;
  let lastAnchor: { planet: CatalogPlanet; center: Vec3 } | undefined;
  let active = true;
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
  let lastMarkers: SkyMarker[] | undefined;

  renderer.setScene({
    planets: catalog.map(planet => ({
      id: planet.id, appearance: planetAppearance(planet), position: planetPosition(planet.orbit, 0),
      radius: planet.radius, spin: { ...planet.spin, referencePlane: planet.orbit },
    })),
    light,
    orbits: catalog.map(planet => ({ planetId: planet.id, points: orbitPath(planet.orbit, 160) })),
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
    const mapRadius = Math.min(stageWidth * .82, stageHeight * .78) / 2;
    overviewDistance = systemRadius * Math.max(2.2, focalLength / mapRadius);
  }

  function invalidate() {
    if (active && selected && !contextLost && !document.hidden && !frame) frame = requestAnimationFrame(draw);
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
      Object.assign(planetGoal, defaultPlanetView);
      Object.assign(planetCamera, planetGoal);
    }
    camera = map ? mapCamera : planetCamera;
    goal = map ? mapGoal : planetGoal;
    onZoom(goal.zoom);
    lastMarkers = undefined;
    onViewChange({ planet, overview });
  }

  function finishFlight() {
    if (nextView) {
      const request = nextView;
      nextView = undefined;
      flight = undefined;
      showView(request.planet, request.overview);
      onFlightChange(null);
    }
  }

  function advanceCamera(delta: number) {
    if (motionPreference.matches) {
      finishFlight();
      Object.assign(camera, goal);
      return;
    }
    if (nextView) return;
    camera.longitude = approach(camera.longitude, goal.longitude, delta);
    camera.latitude = approach(camera.latitude, goal.latitude, delta);
    camera.zoom = approach(camera.zoom, goal.zoom, delta);
  }

  function observationPose(planet: CatalogPlanet, map: boolean): FlightPose {
    if (map) {
      const distance = overviewDistance / mapCamera.zoom;
      const horizontal = distance * Math.cos(mapCamera.latitude);
      return {
        position: [
          light.position[0] - horizontal * Math.sin(mapCamera.longitude),
          light.position[1] + distance * Math.sin(mapCamera.latitude),
          light.position[2] + horizontal * Math.cos(mapCamera.longitude),
        ],
        target: light.position, near: distance - systemRadius * 1.1,
        far: distance + systemRadius * 1.2, exposure: 1,
      };
    }
    const target = planetPosition(planet.orbit, elapsedHours);
    const framing = planet === selected ? planetCamera : defaultPlanetView;
    // At a fixed field of view, the tangent ray to the globe determines its apparent radius.
    const distance = planet.radius * Math.hypot(1, focalLengthToScreenRadius / framing.zoom);
    const horizontal = distance * Math.cos(framing.latitude);
    return {
      position: [
        target[0] - horizontal * Math.sin(framing.longitude),
        target[1] - distance * Math.sin(framing.latitude),
        target[2] + horizontal * Math.cos(framing.longitude),
      ],
      target, near: .1 * planet.radius, far: distance + systemRadius * 2,
      exposure: Math.max(1, planet.orbit.semiMajorAxisAu ** 1.65),
    };
  }

  function flightPose(delta: number, end: FlightPose) {
    if (!nextView || !lastPose) return end;
    if (!flight) {
      const span = Math.hypot(
        end.position[0] - lastPose.position[0],
        end.position[1] - lastPose.position[1],
        end.position[2] - lastPose.position[2],
      );
      flight = {
        sample: createCameraFlight(lastPose, end, lastAnchor?.center, !nextView.overview),
        origin: lastAnchor, elapsed: 0,
        duration: span < 30 ? 560 : 1660 + 360 * Math.min(1, span / (2 * auInSceneUnits)),
      };
    } else {
      flight.elapsed += delta;
    }
    const progress = flight.elapsed / flight.duration;
    if (progress >= 1) {
      finishFlight();
      return end;
    }
    let offset: Vec3 = [0, 0, 0];
    if (flight.origin) {
      const { planet, center } = flight.origin;
      const point = planetPosition(planet.orbit, elapsedHours);
      offset = [point[0] - center[0], point[1] - center[1], point[2] - center[2]];
    }
    return flight.sample(end, progress, offset);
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
    const pose = nextView
      ? flightPose(delta, observationPose(nextView.planet, nextView.overview))
      : observationPose(selected, overview);
    lastPose = pose;
    if (nextView) {
      // Retargeting during departure still needs to clear the nearby globe.
      const nearby = locations.findIndex(body => Math.hypot(
        body.position[0] - pose.position[0], body.position[1] - pose.position[1], body.position[2] - pose.position[2],
      ) < body.radius * 22);
      lastAnchor = nearby < 0 ? undefined : { planet: catalog[nearby], center: locations[nearby].position };
    } else {
      lastAnchor = overview ? undefined : { planet: selected, center: pose.target };
    }
    const mapVisible = overview && !nextView;
    renderer.showOrbits(mapVisible ? selected.id : undefined);
    renderer.draw({ projection: 'perspective', verticalFov, center, ...pose }, elapsedHours);
    const focus = mapVisible ? light.position : locations[catalog.indexOf(selected)].position;
    drawMarkers([...locations, centralStar], selected.id, pose.position, focus);
    if (playing || nextView || camera.longitude !== goal.longitude
      || camera.latitude !== goal.latitude || camera.zoom !== goal.zoom) invalidate();
    else previousFrame = undefined;
  }

  function projectToStage(position: Vec3) {
    const point = renderer.project(position);
    return point && { x: point.x * layout.width - layout.left, y: point.y * layout.height - layout.top };
  }

  function drawMarkers(locations: BodyLocation[], selectedId: string, observer: Vec3, focus: Vec3) {
    const markers: SkyMarker[] = [];
    const map = overview && !nextView;
    const destination = nextView?.overview === false ? nextView.planet.id : undefined;
    for (const body of locations) {
      if (!map && body.id === selectedId && body.id !== destination) continue;
      if (body.id === destination && Math.hypot(
        body.position[0] - observer[0], body.position[1] - observer[1], body.position[2] - observer[2],
      ) < body.radius * 22) continue;
      const point = projectToStage(body.position);
      if (!point || point.x < 6 || point.x > layout.stageWidth - 6 || point.y < 12 || point.y > layout.stageHeight - 12) continue;
      if (!map && isOcculted(observer, body, locations)) continue;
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
    if (nextView) return;
    const initial = overview ? defaultMapView : defaultPlanetView;
    goal.longitude = nearestAngle(camera.longitude, initial.longitude);
    goal.latitude = initial.latitude;
    updateZoom(initial.zoom);
  }

  function pinchDistance() {
    const [first, second] = pointers.values();
    return Math.max(1, Math.hypot(first.x - second.x, first.y - second.y));
  }

  input.addEventListener('wheel', event => {
    if (nextView || event.ctrlKey || !event.deltaY) return;
    const next = zoomBy(goal.zoom, event.deltaY > 0 ? -.05 : .05);
    if (next === goal.zoom) return;
    event.preventDefault();
    updateZoom(next);
  }, { passive: false, signal });

  input.addEventListener('pointerdown', event => {
    if (nextView || pointers.size >= 2 || event.button !== 0) return;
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
    const pitch = dy * sensitivity * (overview ? 1 : -1);
    goal.latitude = camera.latitude = clamp(camera.latitude + pitch, -1.45, 1.45);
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
    if (nextView) return;
    switch (event.key) {
      case 'ArrowLeft': goal.longitude -= .16; break;
      case 'ArrowRight': goal.longitude += .16; break;
      case 'ArrowUp': goal.latitude = clamp(goal.latitude + (overview ? .16 : -.16), -1.45, 1.45); break;
      case 'ArrowDown': goal.latitude = clamp(goal.latitude + (overview ? -.16 : .16), -1.45, 1.45); break;
      default: return;
    }
    event.preventDefault();
    invalidate();
  }, { signal });

  canvas.addEventListener('webglcontextlost', () => {
    contextLost = true;
    suspend();
    finishFlight();
  }, { signal });
  canvas.addEventListener('webglcontextrestored', () => {
    contextLost = false;
    invalidate();
  }, { signal });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      suspend();
      finishFlight();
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
      if (nextView?.planet === entry && nextView.overview === map) return;
      if (!nextView && selected === entry && overview === map) {
        if (!map) reset();
        return;
      }
      nextView = { planet: entry, overview: map };
      flight = undefined;
      clearPointers();
      if (!selected || !lastPose || contextLost || document.hidden || motionPreference.matches) finishFlight();
      else onFlightChange(nextView);
      invalidate();
    },
    setActive(next: boolean) {
      if (active === next) return;
      active = next;
      if (active) updateLayout();
      else {
        clearPointers();
        suspend();
      }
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
      renderer.dispose();
    },
  };
}
