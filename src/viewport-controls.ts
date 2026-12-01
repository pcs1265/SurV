import { createSpaceRenderer } from './space-renderer';
import type { Vec3 } from './space-scene';
import { clamp, planetAppearance, zoomBy, type Planet } from './planets';
import { auInSceneUnits, createStellarLight, earthRadiusKm, orbitPath, planetPosition, star as orionStar, stellarLuminosity } from './stellar-system';
import { approach, nearestAngle, smoothStep } from './camera-motion';
import { arrowPan, initialMapFraming, mapPinch, mapPoint, mapWheelFactor, transformMap } from './map-motion';
import type { StarSystem } from './galaxy';
import {
  createCameraTransfer, createCenteredFlight, createDaylightOrbit, createDirectApproach,
  directApproachBlend, framingFromCamera, mapReturnBlend, orbitUp, projectedSlope, type FlightPose,
} from './camera-flight';

const defaultOrbitView = { longitude: .43, latitude: .21, roll: 0, ...initialMapFraming };
const defaultMapView = { longitude: .36, latitude: .73, roll: 0, ...initialMapFraming };
const verticalFov = 48;
const simulatedHoursPerSecond = .5;
const markerHandoffRadius = 1.25;
const daylightPause = 200;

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
  selected: boolean;
  opacity: number;
  pointOpacity: number;
}

export type ObservationView =
  | { kind: 'map' }
  | { kind: 'star' }
  | { kind: 'planet'; planet: Planet };

interface ObservationTarget {
  id: string;
  name: string;
  radius: number;
  exposure: number;
  positionAt: (hours: number) => Vec3;
}

interface RequestedView {
  view: ObservationView;
  body: ObservationTarget;
  initialFraming: typeof defaultOrbitView;
  approach?: { target: Vec3; screen: { x: number; y: number } | undefined };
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
  system: StarSystem,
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
  const { star, planets } = system;
  const systemRadius = Math.max(...planets.map(({ orbit }) => orbit.semiMajorAxisAu * (1 + orbit.eccentricity))) * auInSceneUnits;
  const light = createStellarLight(star);
  const catalog = planets.map(planet => ({
    ...planet,
    radius: planet.radiusKm / earthRadiusKm,
    exposure: system.id === 'orion' ? Math.max(1, planet.orbit.semiMajorAxisAu ** 1.65)
      : clamp(.85 * planet.orbit.semiMajorAxisAu ** 2 / system.luminosity, .001, 12),
    positionAt: (hours: number) => planetPosition(planet.orbit, hours, star.massSolar),
  }));
  const centralStar: ObservationTarget = {
    id: star.id, name: star.name, radius: light.radius,
    // The close-up exposure preserves the photosphere's brightness variations.
    exposure: .00008 * stellarLuminosity / system.luminosity * (star.radiusSolar / orionStar.radiusSolar) ** 2,
    positionAt: () => light.position,
  };
  const targets = [...catalog, centralStar];
  let pinch: { distance: number; zoom: number } | undefined;
  let mapPinchStart: ReturnType<typeof mapPinch> & { camera: typeof defaultMapView } | undefined;
  const planetCamera = { ...defaultOrbitView };
  const planetGoal = { ...planetCamera };
  const mapCamera = { ...defaultMapView };
  const mapGoal = { ...mapCamera };
  const starCamera = { ...defaultOrbitView };
  const starGoal = { ...starCamera };
  let camera = planetCamera;
  let goal = planetGoal;
  const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
  let currentView: RequestedView | undefined;
  let lastPlanet: Planet | undefined;
  let nextView: RequestedView | undefined;
  let flight: {
    sample: ReturnType<typeof createCameraTransfer>;
    origin?: { body: ObservationTarget; center: Vec3 };
    elapsed: number;
    duration: number;
    mapOpacity: number;
    projection: typeof initialMapFraming;
  } | undefined;
  let daylight: (NonNullable<ReturnType<typeof createDaylightOrbit>> & { elapsed: number }) | undefined;
  let lastPose: FlightPose | undefined;
  let lastAnchor: { body: ObservationTarget; center: Vec3 } | undefined;
  let active = true;
  let playing = false;
  let contextLost = false;
  let previousTime: number | undefined;
  let previousFrame: number | undefined;
  let elapsedHours = 0;
  let frame = 0;
  let layoutDirty = true;
  let center: readonly [number, number] = [.5, .5];
  let focalLength = 1;
  let focalLengthToScreenRadius = 1;
  let overviewDistance = systemRadius * 10;
  let layout = { width: 1, height: 1, left: 0, top: 0, stageWidth: 1, stageHeight: 1 };
  let lastMarkers: SkyMarker[] | undefined;
  let mapOpacity = 0;
  let lastProjection = initialMapFraming;

  renderer.setScene({
    planets: catalog.map(planet => ({
      id: planet.id, appearance: planetAppearance(planet), position: planet.positionAt(0),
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
    focalLength = height / (2 * Math.tan(verticalFov * Math.PI / 360));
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
    if (active && currentView && !contextLost && !document.hidden && !frame) frame = requestAnimationFrame(draw);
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
      if (stage.hasPointerCapture(id)) stage.releasePointerCapture(id);
    }
    pinch = undefined;
    mapPinchStart = undefined;
    input.classList.remove('dragging');
  }

  function finishFlight() {
    if (!nextView) return;
    const { approach, ...arrived } = nextView;
    currentView = arrived;
    nextView = undefined;
    flight = undefined;
    clearPointers();
    const { view } = currentView;
    if (view.kind === 'planet' && (lastPlanet !== view.planet || approach)) {
      lastPlanet = view.planet;
      Object.assign(planetGoal, currentView.initialFraming);
      Object.assign(planetCamera, planetGoal);
    }
    if (view.kind === 'star' && approach) {
      Object.assign(starGoal, currentView.initialFraming);
      Object.assign(starCamera, starGoal);
    }
    camera = view.kind === 'map' ? mapCamera : view.kind === 'star' ? starCamera : planetCamera;
    goal = view.kind === 'map' ? mapGoal : view.kind === 'star' ? starGoal : planetGoal;
    if (view.kind === 'planet' && approach) {
      const turn = createDaylightOrbit(observationPose(currentView), light.position);
      if (turn) {
        const finalFraming = turn.sample(1);
        currentView.initialFraming = { ...currentView.initialFraming, ...finalFraming };
        if (motionPreference.matches || contextLost || document.hidden) {
          Object.assign(camera, finalFraming);
          Object.assign(goal, finalFraming);
        } else {
          daylight = { ...turn, elapsed: 0 };
        }
      }
    }
    onZoom(goal.zoom);
    lastMarkers = undefined;
    onViewChange(view);
    onFlightChange(null);
  }

  function advanceCamera(delta: number) {
    if (motionPreference.matches) {
      finishFlight();
      if (daylight) {
        Object.assign(goal, daylight.sample(1));
        daylight = undefined;
      }
      Object.assign(camera, goal);
      return;
    }
    if (nextView) return;
    if (daylight) {
      daylight.elapsed += delta;
      if (daylight.elapsed <= daylightPause) return;
      const progress = Math.min(1, (daylight.elapsed - daylightPause) / daylight.duration);
      const framing = daylight.sample(progress);
      Object.assign(camera, framing);
      Object.assign(goal, framing);
      if (progress === 1) daylight = undefined;
      return;
    }
    camera.longitude = approach(camera.longitude, goal.longitude, delta);
    camera.latitude = approach(camera.latitude, goal.latitude, delta);
    camera.roll = approach(camera.roll, goal.roll, delta);
    camera.zoom = approach(camera.zoom, goal.zoom, delta);
    camera.panX = approach(camera.panX, goal.panX, delta);
    camera.panY = approach(camera.panY, goal.panY, delta);
  }

  function initialPlanetFraming(planet: Planet, body: ObservationTarget) {
    if (system.id === 'orion') return defaultOrbitView;
    const [x, y, z] = body.positionAt(elapsedHours);
    const longitude = Math.atan2(x, -z) + (planet.appearance.seed % 2 === 0 ? .78 : -.78);
    return { ...defaultOrbitView, longitude, latitude: .17 + Math.asin(y / Math.hypot(x, y, z)) * .45 };
  }

  function observationPose({ view, body, initialFraming, approach }: RequestedView): FlightPose {
    if (view.kind === 'map') {
      const distance = overviewDistance;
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
    const target = body.positionAt(elapsedHours);
    const framing = approach ? initialFraming : view.kind === 'star' ? starCamera
      : view.planet === lastPlanet ? planetCamera : initialFraming;
    // At a fixed field of view, the tangent ray to the globe determines its apparent radius.
    const distance = body.radius * Math.hypot(1, focalLengthToScreenRadius / framing.zoom);
    const horizontal = distance * Math.cos(framing.latitude);
    return {
      position: [
        target[0] - horizontal * Math.sin(framing.longitude),
        target[1] - distance * Math.sin(framing.latitude),
        target[2] + horizontal * Math.cos(framing.longitude),
      ],
      target,
      up: orbitUp(framing.longitude, framing.latitude, framing.roll),
      near: .1 * body.radius, far: distance + systemRadius * 2, exposure: body.exposure,
    };
  }

  function flightPose(delta: number, end: FlightPose) {
    if (!nextView || !lastPose || !currentView) return end;
    if (!flight) {
      const span = Math.hypot(
        end.position[0] - lastPose.position[0],
        end.position[1] - lastPose.position[1],
        end.position[2] - lastPose.position[2],
      );
      const centered = currentView.body === centralStar && nextView.body === centralStar
        && lastPose.target.every((coordinate, axis) => coordinate === light.position[axis]);
      const destination = nextView;
      const obstacles = targets.filter(body => body !== lastAnchor?.body
        && (destination.view.kind === 'map' || body !== destination.body))
        .map(body => ({ position: body.positionAt(elapsedHours), radius: body.radius }));
      let sample;
      if (destination.view.kind === 'star' && centered) {
        sample = createCenteredFlight(lastPose, end);
      } else if (destination.approach && mapOpacity === 1) {
        sample = createDirectApproach(lastPose, end, destination.approach.target, obstacles);
      } else {
        sample = createCameraTransfer(lastPose, end, lastAnchor?.center, obstacles, destination.view.kind === 'map' ? 'map' : 'body');
      }
      flight = {
        sample,
        origin: lastAnchor, elapsed: 0, mapOpacity, projection: lastProjection,
        duration: span < 30 ? 560 : 1660 + 360 * Math.min(1, span / (2 * auInSceneUnits)),
      };
    } else {
      // A stalled frame must not skip the close zoom and jump straight to the globe.
      flight.elapsed += Math.min(83, delta);
    }
    const progress = flight.elapsed / flight.duration;
    if (progress >= 1) {
      finishFlight();
      return end;
    }
    let offset: Vec3 = [0, 0, 0];
    if (flight.origin) {
      const { body, center } = flight.origin;
      const point = body.positionAt(elapsedHours);
      offset = [point[0] - center[0], point[1] - center[1], point[2] - center[2]];
    }
    return flight.sample(end, progress, offset);
  }

  function draw(timestamp: number) {
    frame = 0;
    if (!currentView) return;
    if (playing && previousTime !== undefined) {
      // Keep short-period planets from leaping forward after a stalled render.
      elapsedHours += Math.min(100, timestamp - previousTime) * simulatedHoursPerSecond / 1000;
    }
    previousTime = playing ? timestamp : undefined;
    const delta = timestamp - (previousFrame ?? timestamp - 1000 / 60);
    previousFrame = timestamp;
    advanceCamera(Math.min(65, delta));
    if (layoutDirty) {
      resize();
      layoutDirty = false;
    }
    const locations: BodyLocation[] = targets.map(({ id, name, radius, positionAt }) => ({
      id, name, radius, position: positionAt(elapsedHours),
    }));
    for (const body of locations) {
      if (body.id !== star.id) renderer.setPlanetPosition(body.id, body.position);
    }
    const pose = nextView ? flightPose(delta, observationPose(nextView)) : observationPose(currentView);
    lastPose = pose;
    const mapVisible = currentView.view.kind === 'map' && !nextView;
    if (nextView) {
      // A redirected flight still needs to depart radially from any nearby body.
      const nearby = locations.findIndex(body => Math.hypot(
        body.position[0] - pose.position[0], body.position[1] - pose.position[1], body.position[2] - pose.position[2],
      ) < body.radius * 22);
      lastAnchor = nearby < 0 ? undefined : { body: targets[nearby], center: locations[nearby].position };
    } else {
      lastAnchor = mapVisible ? undefined : { body: currentView.body, center: pose.target };
    }
    mapOpacity = Number(mapVisible);
    let projection = mapVisible ? mapCamera : initialMapFraming;
    if (nextView && flight) {
      const enteringMap = nextView.view.kind === 'map';
      const progress = flight.elapsed / flight.duration;
      const blend = enteringMap ? mapReturnBlend(progress) : smoothStep(Math.min(1, progress / .6));
      mapOpacity = flight.mapOpacity + (Number(enteringMap) - flight.mapOpacity) * blend;
      const start = flight.projection;
      const end = enteringMap ? mapCamera : initialMapFraming;
      const movement = enteringMap ? blend : smoothStep(progress);
      projection = {
        panX: start.panX + (end.panX - start.panX) * movement,
        panY: start.panY + (end.panY - start.panY) * movement,
        zoom: start.zoom * (end.zoom / start.zoom) ** movement,
      };
      const screen = nextView.approach?.screen;
      if (screen) {
        const slope = projectedSlope(pose, nextView.body.positionAt(elapsedHours));
        if (slope) {
          // Keep the marker in view as the lens zoom and pointing direction change.
          const remaining = 1 - directApproachBlend(progress);
          const focal = focalLength * projection.zoom;
          projection.panX = screen.x * remaining - slope.x * focal / layout.stageWidth;
          projection.panY = screen.y * remaining - slope.y * focal / layout.stageHeight;
        }
      }
    }
    lastProjection = { ...projection };
    const screenCenter = [
      center[0] + projection.panX * layout.stageWidth / layout.width,
      center[1] + projection.panY * layout.stageHeight / layout.height,
    ] as const;
    const fov = 2 * Math.atan(Math.tan(verticalFov * Math.PI / 360) / projection.zoom) * 180 / Math.PI;
    renderer.showOrbits((lastPlanet ?? planets[0]).id, mapOpacity);
    renderer.draw({ projection: 'perspective', verticalFov: fov, center: screenCenter, ...pose }, elapsedHours);
    const selectedId = currentView.view.kind === 'map' ? undefined : currentView.body.id;
    drawMarkers(locations, selectedId, pose.position, currentView.body.positionAt(elapsedHours), focalLength * projection.zoom);
    if (playing || nextView || daylight || camera.longitude !== goal.longitude || camera.roll !== goal.roll
      || camera.latitude !== goal.latitude || camera.zoom !== goal.zoom
      || camera.panX !== goal.panX || camera.panY !== goal.panY) invalidate();
    else previousFrame = undefined;
  }

  function projectToStage(position: Vec3) {
    const point = renderer.project(position);
    return point && { x: point.x * layout.width - layout.left, y: point.y * layout.height - layout.top };
  }

  function drawMarkers(locations: BodyLocation[], selectedId: string | undefined, observer: Vec3, focus: Vec3, projectionFocalLength: number) {
    const markers: SkyMarker[] = [];
    const destination = nextView?.view.kind === 'map' ? undefined : nextView?.body.id;
    for (const body of locations) {
      if (!nextView && body.id === selectedId) continue;
      const point = projectToStage(body.position);
      if (!point || point.x < 6 || point.x > layout.stageWidth - 6 || point.y < 12 || point.y > layout.stageHeight - 12) continue;
      if (!mapOpacity && isOcculted(observer, body, locations)) continue;
      const distance = Math.hypot(
        body.position[0] - observer[0], body.position[1] - observer[1], body.position[2] - observer[2],
      );
      const activeBody = body.id === selectedId || body.id === destination;
      const opacity = activeBody ? smoothStep(clamp((distance / body.radius - 8) / 14, 0, 1)) : 1;
      if (opacity === 0) continue;
      const apparentRadius = projectionFocalLength / Math.sqrt(Math.max(1, (distance / body.radius) ** 2 - 1));
      const pointOpacity = 1 - smoothStep(clamp((apparentRadius - markerHandoffRadius) / 2, 0, 1));
      const distanceAu = Math.hypot(body.position[0] - focus[0], body.position[1] - focus[1], body.position[2] - focus[2]) / auInSceneUnits;
      markers.push({
        id: body.id, name: body.name, distanceAu: Math.round(distanceAu * 100) / 100,
        selected: mapOpacity > 0 && body.id === (lastPlanet ?? planets[0]).id, opacity, pointOpacity,
        x: Math.round(point.x * 4) / (layout.stageWidth * 4),
        y: Math.round(point.y * 4) / (layout.stageHeight * 4),
      });
    }
    if (lastMarkers?.length === markers.length && markers.every((marker, index) => {
      const previous = lastMarkers?.[index];
      return previous?.id === marker.id && previous.x === marker.x && previous.y === marker.y
        && previous.distanceAu === marker.distanceAu && previous.selected === marker.selected && previous.opacity === marker.opacity
        && previous.pointOpacity === marker.pointOpacity;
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
    daylight = undefined;
    const initial = currentView?.view.kind === 'map' ? defaultMapView : currentView?.initialFraming ?? defaultOrbitView;
    goal.longitude = nearestAngle(camera.longitude, initial.longitude);
    goal.latitude = initial.latitude;
    goal.roll = nearestAngle(camera.roll, initial.roll);
    goal.panX = initial.panX;
    goal.panY = initial.panY;
    updateZoom(initial.zoom);
  }

  function pinchDistance() {
    const [first, second] = pointers.values();
    return Math.max(1, Math.hypot(first.x - second.x, first.y - second.y));
  }

  function isMap() {
    return currentView?.view.kind === 'map';
  }

  function applyMap(next: typeof mapCamera) {
    Object.assign(mapCamera, next);
    if (mapGoal.zoom !== next.zoom) onZoom(next.zoom);
    Object.assign(mapGoal, next);
    invalidate();
  }

  stage.addEventListener('wheel', event => {
    if (nextView || event.ctrlKey || !event.deltaY || contextLost) return;
    daylight = undefined;
    if (isMap()) {
      event.preventDefault();
      const anchor = mapPoint(stage, event.clientX, event.clientY);
      applyMap(transformMap(mapCamera, mapWheelFactor(event, layout.stageHeight), anchor));
    } else {
      const next = zoomBy(goal.zoom, event.deltaY > 0 ? -.05 : .05);
      if (next === goal.zoom) return;
      event.preventDefault();
      updateZoom(next);
    }
  }, { passive: false, signal });

  stage.addEventListener('contextmenu', event => {
    if (isMap()) event.preventDefault();
  }, { signal });

  stage.addEventListener('pointerdown', event => {
    if (nextView || !currentView || contextLost || pointers.size >= 2 || (event.button !== 0 && !(isMap() && event.button === 2))) return;
    const existing = pointers.values().next().value;
    if (existing && (event.pointerType !== 'touch' || existing.type !== 'touch')) return;
    daylight = undefined;
    const marker = (event.target as HTMLElement).closest('.marker-label, .marker-dot');
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY, type: event.pointerType });
    if (!marker) {
      stage.setPointerCapture(event.pointerId);
      input.classList.add('dragging');
    }
    if (pointers.size === 2) {
      if (isMap()) mapPinchStart = { ...mapPinch(stage, pointers.values()), camera: { ...mapCamera } };
      else {
        pinch = { distance: pinchDistance(), zoom: camera.zoom };
        updateZoom(Math.round(camera.zoom * 100) / 100);
      }
    } else {
      goal.longitude = camera.longitude;
      goal.latitude = camera.latitude;
    }
  }, { signal });

  stage.addEventListener('pointermove', event => {
    const point = pointers.get(event.pointerId);
    if (!point) return;
    const dx = event.clientX - point.x;
    const dy = event.clientY - point.y;
    if (!stage.hasPointerCapture(event.pointerId)) {
      if (pointers.size === 1 && Math.hypot(dx, dy) < 5) return;
      stage.setPointerCapture(event.pointerId);
      input.classList.add('dragging');
    }
    const map = isMap();
    point.x = event.clientX;
    point.y = event.clientY;
    if (mapPinchStart) {
      const { midpoint, distance } = mapPinch(stage, pointers.values());
      applyMap(transformMap(mapPinchStart.camera, distance / mapPinchStart.distance, mapPinchStart.midpoint, midpoint));
      return;
    }
    if (pinch) {
      updateZoom(zoomBy(0, pinch.zoom * pinchDistance() / pinch.distance), true);
      return;
    }
    if (map && (event.shiftKey || event.buttons === 2)) {
      applyMap(transformMap(mapCamera, 1, undefined, { x: dx / layout.stageWidth, y: dy / layout.stageHeight }));
      return;
    }
    const sensitivity = 3 / Math.max(1, Math.min(input.clientWidth, input.clientHeight));
    goal.longitude = camera.longitude += dx * sensitivity;
    const pitch = dy * sensitivity * (map ? 1 : -1);
    const latitudeLimit = Math.max(1.45, Math.abs(camera.latitude), Math.abs(currentView?.initialFraming.latitude ?? 0));
    goal.latitude = camera.latitude = clamp(camera.latitude + pitch, -latitudeLimit, latitudeLimit);
    invalidate();
  }, { signal });

  function releasePointer(event: PointerEvent) {
    if (event.type === 'lostpointercapture' && event.target !== stage) return;
    if (!pointers.delete(event.pointerId)) return;
    pinch = undefined;
    mapPinchStart = undefined;
    if (pointers.size) return;
    input.classList.remove('dragging');
  }

  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
    stage.addEventListener(event, releasePointer, { signal });
  }

  input.addEventListener('keydown', event => {
    if (nextView || event.ctrlKey || event.metaKey) return;
    const map = isMap();
    const direction = arrowPan(event.key);
    if (direction || event.key === '+' || event.key === '=' || event.key === '-') daylight = undefined;
    if (map && direction && event.shiftKey) {
      event.preventDefault();
      applyMap(transformMap(mapCamera, 1, undefined, direction));
      return;
    }
    if (event.key === '+' || event.key === '=' || event.key === '-') {
      event.preventDefault();
      if (map) applyMap(transformMap(mapCamera, event.key === '-' ? 1 / 1.2 : 1.2));
      else updateZoom(zoomBy(goal.zoom, event.key === '-' ? -.1 : .1));
      return;
    }
    if (event.key === 'Home') {
      event.preventDefault();
      reset();
      return;
    }
    const pitch = map ? .16 : -.16;
    const latitudeLimit = Math.max(1.45, Math.abs(camera.latitude), Math.abs(currentView?.initialFraming.latitude ?? 0));
    switch (event.key) {
      case 'ArrowLeft': goal.longitude -= .16; break;
      case 'ArrowRight': goal.longitude += .16; break;
      case 'ArrowUp': goal.latitude = clamp(goal.latitude + pitch, -latitudeLimit, latitudeLimit); break;
      case 'ArrowDown': goal.latitude = clamp(goal.latitude - pitch, -latitudeLimit, latitudeLimit); break;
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
    requestView(view: ObservationView) {
      const body = view.kind === 'planet' ? catalog.find(planet => planet.id === view.planet.id) : centralStar;
      if (!body) return;
      const requested = nextView ?? currentView;
      if (requested?.view.kind === view.kind && requested.body === body) return;
      let initialFraming = view.kind === 'planet' ? initialPlanetFraming(view.planet, body) : defaultOrbitView;
      let approach: RequestedView['approach'];
      const fromMap = currentView?.view.kind === 'map' && !nextView;
      if (view.kind !== 'map' && lastPose && (view.kind === 'planet' || !fromMap)) {
        const target = body.positionAt(elapsedHours);
        const point = fromMap ? projectToStage(target) : undefined;
        approach = { target, screen: point && {
          x: point.x / layout.stageWidth - .5, y: point.y / layout.stageHeight - .5,
        } };
        initialFraming = {
          ...initialFraming, ...framingFromCamera(lastPose, target),
          zoom: view.kind === 'star' ? starCamera.zoom : lastPlanet === view.planet ? planetCamera.zoom : initialFraming.zoom,
        };
      }
      daylight = undefined;
      nextView = { view, body, initialFraming, approach };
      flight = undefined;
      clearPointers();
      if (!currentView || !lastPose || contextLost || document.hidden || motionPreference.matches) finishFlight();
      else onFlightChange(view);
      invalidate();
    },
    setActive(next: boolean) {
      if (active === next) return;
      active = next;
      if (active) updateLayout();
      else {
        daylight = undefined;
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
      if (nextView) return;
      daylight = undefined;
      if (isMap()) applyMap(transformMap(mapCamera, Math.exp(amount * 1.8)));
      else updateZoom(zoomBy(goal.zoom, amount));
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
