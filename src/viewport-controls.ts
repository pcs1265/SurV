import { minorScene, type MinorBody } from './minor-bodies';
import type { SimulationClock } from './simulation-clock';
import { moonBasis, type Moon } from './satellites';
import type { SpaceRenderer } from './space-renderer';
import type { Vec3 } from './space-scene';
import { clamp, maxZoom, minZoom, planetAppearance, surfaceGravity, type Planet } from './planets';
import { auInSceneUnits, createStellarLight, earthRadiusKm } from './stellar-system';
import { companionsOf, createSystemSimulation } from './system-simulation';
import { approach, approachMap, approachOrbit, cameraBlend, cameraEasing, nearestAngle, orbitLatitudeLimit, orbitSensitivity, orbitStep, smoothStep } from './camera-motion';
import { arrowPan, mapMaxZoom, mapMinZoom, mapPinch, mapPoint, mapWheelFactor, navigationFov, zoomStep, type MapPoint } from './map-motion';
import type { StarSystem } from './galaxy';
import { initialOrbitMapView, moveOrbitMapCamera, orbitMapDirection, orbitMapDistance, orbitSystemRadius } from './orbit-map-camera';
import { createBlackHoleScene, diskInclinations } from './black-hole';
import {
  createCameraTransfer, framingFromCamera, orbitUp, type FlightHistory, type FlightPose,
} from './camera-flight';

import { advanceFlightElapsed } from './flight-clock';

const defaultOrbitView = { longitude: .43, latitude: .21, roll: 0, zoom: 1 };
const realtimePlaybackInterval = 1000 / 8;
const acceleratedPlaybackInterval = 1000 / 30;
const markerHandoffRadius = 1.25;
export type ZoomLimit = 'minimum' | 'maximum' | null;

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
  moon?: boolean;
  minorType?: string;
  selected: boolean;
  opacity: number;
  pointOpacity: number;
}

export type ObservationView =
  | { kind: 'map' }
  | { kind: 'central'; bodyId?: string }
  | { kind: 'planet'; planet: Planet | Moon | MinorBody };

export interface BlackHolePose {
  inclination: number;
  distanceKm: number;
}

interface ObservationTarget {
  id: string;
  name: string;
  radius: number;
  positionAt: (hours: number) => Vec3;
}

interface RequestedView {
  view: ObservationView;
  body: ObservationTarget;
  initialFraming: typeof defaultOrbitView;
  approach?: boolean;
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
  renderer: SpaceRenderer,
  canvas: HTMLCanvasElement,
  input: HTMLDivElement,
  system: StarSystem,
  clock: SimulationClock,
  onZoomLimit: (limit: ZoomLimit) => void,
  onMarkers: (markers: SkyMarker[]) => void,
  onViewChange: (view: ObservationView) => void,
  onFlightChange: (view: ObservationView | null) => void,
  onBlackHolePose: (pose: BlackHolePose) => void,
) {
  const stage = input.parentElement!;
  const listeners = new AbortController();
  const { signal } = listeners;
  const pointers = new Map<number, { x: number; y: number; type: string; pan: boolean; dragging: boolean }>();
  const { star, blackHole, planets, binary } = system;
  const centerBody = blackHole ?? star;
  const compactObject = blackHole && createBlackHoleScene(blackHole);
  const systemCenter: Vec3 = compactObject?.position ?? [0, 0, 0];
  let elapsedHours = clock.hours();
  const simulation = createSystemSimulation(system);
  const positionOf = (id: string) => (hours: number) => simulation.stateAt(hours).get(id)!.position;
  const stars = star ? binary ? [star, binary.companion] : [star] : [];
  const lights = stars.map(body => {
    const positionAt = positionOf(body.id);
    return { ...createStellarLight(body, positionAt(elapsedHours)), positionAt };
  });
  const systemRadius = compactObject ? compactObject.horizonRadius * 100
    : orbitSystemRadius(system);
  const catalog = planets.map(planet => {
    return {
      ...planet,
      ring: companionsOf(system, planet).ring,
      radius: planet.radiusKm / earthRadiusKm,
      positionAt: positionOf(planet.id),
    };
  });
  const centralTargets: ObservationTarget[] = compactObject ? [{
    id: centerBody.id, name: centerBody.name, radius: compactObject.horizonRadius * compactObject.diskOuterRadius,
    positionAt: () => systemCenter,
  }] : stars.map((body, index) => ({
    id: body.id, name: body.name, radius: lights[index].radius,
    positionAt: lights[index].positionAt,
  }));
  const moons = planets.flatMap(parent => companionsOf(system, parent).moons);
  const moonsById = new Map(moons.map(moon => [moon.id, moon]));
  const moonTargets = moons.map(moon => ({
    ...moon, radius: moon.radiusKm / earthRadiusKm, positionAt: positionOf(moon.id),
  }));
  const orbiters = [...catalog, ...moonTargets];
  const minors = minorScene(system, centralTargets[0].positionAt);
  const smallTargets = minors?.targets.map(body => ({ ...body, radius: body.radiusKm / earthRadiusKm })) ?? [];
  const minorTypes = new Map(smallTargets.map(body => [body.id, body.type]));
  const targets = [...orbiters, ...centralTargets, ...smallTargets];
  let pinch: ReturnType<typeof mapPinch> | undefined;
  const planetCamera = { ...defaultOrbitView };
  const planetGoal = { ...planetCamera };
  const defaultMapView = initialOrbitMapView(system, systemCenter);
  const mapCamera = { ...defaultMapView };
  const mapGoal = { ...mapCamera };
  const defaultCentralView = blackHole
    ? { ...defaultOrbitView, latitude: (diskInclinations.oblique - 90) * Math.PI / 180 } : defaultOrbitView;
  const centralCamera = { ...defaultCentralView };
  const centralGoal = { ...centralCamera };
  let camera = planetCamera;
  let goal = planetGoal;
  let reframe: { start: typeof planetCamera; map: typeof mapCamera; blend: ReturnType<typeof cameraEasing> } | undefined;
  const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
  let currentView: RequestedView | undefined;
  let lastPlanet: Planet | Moon | MinorBody | undefined;
  let selectedBodyId: string | undefined;
  let nextView: RequestedView | undefined;
  let history: FlightHistory | undefined;
  let flight: ReturnType<typeof createCameraTransfer> & {
    origin?: { body: ObservationTarget; center: Vec3 };
    elapsed: number;
    mapOpacity: number;
  } | undefined;
  let lastPose: FlightPose | undefined;
  let lastAnchor: { body: ObservationTarget; center: Vec3 } | undefined;
  let active = true;
  let travelling = false;
  let contextLost = false;
  let playbackTimer: number | undefined;
  let previousFrame: number | undefined;
  let locationHours = NaN;
  let locations: BodyLocation[] = [];
  let layoutDirty = true;
  let center: readonly [number, number] = [.5, .5];
  let focalLength = 1;
  let focalLengthToScreenRadius = 1;
  let overviewDistance = systemRadius * 10;
  let layout = { width: 1, height: 1, left: 0, top: 0, stageWidth: 1, stageHeight: 1 };
  let lastMarkers: SkyMarker[] | undefined;
  let lastBlackHolePose: BlackHolePose | undefined;
  let mapOpacity = 0;

  // Roll back default volume activation until appearance and frame-time gates pass.
  // Only an explicit body ID enables the experimental renderer.
  const experimentalVolumeId=new URLSearchParams(window.location.search).get('volumeAtmosphere');
  renderer.setSystem(system, {
    planets: orbiters.map(planet => ({
      id: planet.id, appearance: 'parent' in planet ? planet.appearance : planetAppearance(planet), position: planet.positionAt(elapsedHours),
      radius: planet.radius,
      volumeAtmosphere: experimentalVolumeId===planet.id?{
        atmosphere:planet.atmosphere,radiusKm:planet.radiusKm,gravity:surfaceGravity(planet),
        temperatureC:planet.temperatureC,seed:('parent' in planet?planet.appearance:planetAppearance(planet)).seed,rotationHours:'parent' in planet?planet.periodHours:planet.spin.periodHours,
      }:undefined,
      ring: 'parent' in planet ? undefined : planet.ring,
      spin: 'parent' in planet ? {
        ...planet.parent.spin, referencePlane: planet.parent.orbit,
        periodHours: planet.periodHours, primeMeridianDegrees: planet.phase * 180 / Math.PI,
      } : { ...planet.spin, referencePlane: planet.orbit },
    })),
    lights, minors,
    blackHole: compactObject,
    orbits: [
      ...smallTargets.map(({ id, kind, positionAt, basisAt }) => ({
        bodyId: id, positionAt, basisAt, selectedOnly: kind === 'asteroid',
      })),
      ...moonTargets.map(moon => ({
        bodyId: moon.id, positionAt: moon.positionAt, basisAt: (hours: number) => moonBasis(moon, hours),
      })),
      ...catalog.map(planet => ({
        bodyId: planet.id, positionAt: planet.positionAt, basisAt: (hours: number) => simulation.planetOrbitBasis(planet, hours),
      })),
      ...(binary ? centralTargets.map(body => ({
        bodyId: body.id, positionAt: body.positionAt, basisAt: (hours: number) => simulation.stellarOrbitBasis(body.id, hours),
      })) : []),
    ],
  });

  function resize() {
    const viewport = canvas.getBoundingClientRect();
    const anchor = stage.getBoundingClientRect();
    const width = Math.max(1, viewport.width);
    const height = Math.max(1, viewport.height);
    const screenRadius = Math.max(1, Math.min(anchor.width * .76, anchor.height * .79) / 2);
    focalLength = height / (2 * Math.tan(navigationFov * Math.PI / 360));
    focalLengthToScreenRadius = focalLength / screenRadius;
    const x = anchor.left + anchor.width / 2 - viewport.left;
    const y = anchor.top + anchor.height / 2 - viewport.top;
    center = [x / width, y / height];
    const stageWidth = Math.max(1, anchor.width);
    const stageHeight = Math.max(1, anchor.height);
    layout = { width, height, left: anchor.left - viewport.left, top: anchor.top - viewport.top, stageWidth, stageHeight };
    overviewDistance = orbitMapDistance(systemRadius, stageWidth, stageHeight, focalLength);
  }

  function requestUpdate(slowPlayback: boolean) {
    window.clearTimeout(playbackTimer);
    if (active && currentView && !contextLost && !document.hidden) renderer.requestSystemUpdate(draw, slowPlayback);
  }

  function invalidate() {
    requestUpdate(false);
  }

  function suspend() {
    window.clearTimeout(playbackTimer);
    renderer.cancelSystemUpdate(draw);
    previousFrame = undefined;
    history = undefined;
  }

  function clearPointers() {
    const activePointers = [...pointers.keys()];
    pointers.clear();
    for (const id of activePointers) {
      if (stage.hasPointerCapture(id)) stage.releasePointerCapture(id);
    }
    pinch = undefined;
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
    if (view.kind === 'central' && approach) {
      Object.assign(centralGoal, currentView.initialFraming);
      Object.assign(centralCamera, centralGoal);
    }
    camera = view.kind === 'map' ? mapCamera : view.kind === 'central' ? centralCamera : planetCamera;
    goal = view.kind === 'map' ? mapGoal : view.kind === 'central' ? centralGoal : planetGoal;
    notifyZoomLimit(goal.zoom, view.kind === 'map');
    lastMarkers = undefined;
    onViewChange(view);
    onFlightChange(null);
  }

  function advanceCamera(delta: number) {
    if (motionPreference.matches) {
      finishFlight();
      Object.assign(camera, goal);
      reframe = undefined;
      return;
    }
    if (nextView) return;
    const blend = reframe?.blend(delta) ?? cameraBlend(delta);
    if (isMap()) {
      Object.assign(mapCamera, approachMap(reframe?.map ?? mapCamera, mapGoal, blend, overviewDistance));
    } else {
      const start = reframe?.start ?? camera;
      const roll = approach(start.roll, goal.roll, blend);
      const targetZoom = Math.log(goal.zoom);
      const zoom = approach(Math.log(start.zoom), targetZoom, blend);
      Object.assign(camera, approachOrbit(start, goal, blend), { roll, zoom: zoom === targetZoom ? goal.zoom : Math.exp(zoom) });
    }
    if (!cameraMoving()) reframe = undefined;
  }

  function cameraMoving() {
    return camera.longitude !== goal.longitude || camera.latitude !== goal.latitude || camera.roll !== goal.roll
      || camera.zoom !== goal.zoom || (isMap() && mapCamera.pivot !== mapGoal.pivot);
  }

  function initialPlanetFraming(planet: Planet | Moon | MinorBody, body: ObservationTarget) {
    if ('kind' in planet) {
      const host = planet.host === 'primary' ? centralTargets[0].positionAt(elapsedHours) : systemCenter;
      const [x, y, z] = body.positionAt(elapsedHours).map((v, i) => v - host[i]);
      return { ...defaultOrbitView, longitude: Math.atan2(x, -z) + .72, latitude: Math.atan2(y, Math.hypot(x, z)) };
    }
    const parent = 'parent' in planet ? planet.parent : planet;
    const ring = 'parent' in planet ? undefined : companionsOf(system, parent).ring;
    const zoom = ring ? 1.12 / ring.outer : 1;
    const position = body.positionAt(elapsedHours);
    const host = parent.orbitCenter === 'primary' ? centralTargets[0].positionAt(elapsedHours) : systemCenter;
    const [x, y, z] = position.map((coordinate, axis) => coordinate - host[axis]);
    const longitude = Math.atan2(x, -z) + (planet.appearance.seed % 2 === 0 ? .78 : -.78);
    // Frame the illuminated hemisphere on direct entry. Keep an elevated
    // view of ringed bodies so the ring plane remains visible.
    const latitude = ring ? .82 : .17 + Math.atan2(y, Math.hypot(x, z)) * .45;
    return { ...defaultOrbitView, zoom, longitude, latitude };
  }

  function observationPose({ view, body, initialFraming, approach }: RequestedView): FlightPose {
    if (view.kind === 'map') {
      const { zoom, pivot, longitude, latitude } = mapCamera;
      const distance = overviewDistance / zoom;
      const { forward, up } = orbitMapDirection(longitude, latitude);
      const centerDepth = distance + (systemCenter[0] - pivot[0]) * forward[0]
        + (systemCenter[1] - pivot[1]) * forward[1] + (systemCenter[2] - pivot[2]) * forward[2];
      return {
        position: [
          pivot[0] - forward[0] * distance,
          pivot[1] - forward[1] * distance,
          pivot[2] - forward[2] * distance,
        ],
        target: pivot, up, near: Math.max(distance * .001, centerDepth - systemRadius * 1.1),
        far: Math.max(distance, centerDepth + systemRadius * 1.2),
      };
    }
    const target = body.positionAt(elapsedHours);
    const framing = approach ? initialFraming : view.kind === 'central' ? centralCamera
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
      near: .1 * body.radius, far: distance + systemRadius * 2,
    };
  }

  function flightPose(delta: number, end: FlightPose) {
    if (!nextView || !lastPose || !currentView) return end;
    if (!flight) {
      const transfer = createCameraTransfer(lastPose, end, lastAnchor?.center, locations, history);
      flight = { ...transfer, origin: lastAnchor, elapsed: 0, mapOpacity };
    } else {
      // The path is sampled analytically at elapsed time. A dropped frame
      // does not make the physical simulation or the flight clock run slower.
      flight.elapsed = advanceFlightElapsed(flight.elapsed, delta, flight.duration);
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
    return flight.sample(end, progress, offset, locations);
  }

  function draw(timestamp: number) {
    if (!currentView) return;
    elapsedHours = clock.hours();
    const delta = timestamp - (previousFrame ?? timestamp - 1000 / 60);
    previousFrame = timestamp;
    if (layoutDirty) {
      resize();
      layoutDirty = false;
    }
    advanceCamera(delta);
    if (locationHours !== elapsedHours) {
      locations = targets.map(({ id, name, radius, positionAt }) => ({ id, name, radius, position: positionAt(elapsedHours) }));
      // The first entries are the same orbiters in the same order.
      // Reuse the resolved simulation positions rather than sampling twice.
      for (let i = 0; i < orbiters.length; i++) renderer.setPlanetPosition(orbiters[i].id, locations[i].position);
      locationHours = elapsedHours;
    }
    const pose = nextView ? flightPose(delta, observationPose(nextView)) : observationPose(currentView);
    history = lastPose && delta > 0 ? { pose: lastPose, delta } : undefined;
    lastPose = pose;
    const mapVisible = currentView.view.kind === 'map' && !nextView;
    if (nextView) {
      // Keep following local orbital motion when redirected near a body.
      const nearby = locations.findIndex(body => Math.hypot(
        body.position[0] - pose.position[0], body.position[1] - pose.position[1], body.position[2] - pose.position[2],
      ) < body.radius * 22);
      lastAnchor = nearby < 0 ? undefined : { body: targets[nearby], center: locations[nearby].position };
    } else {
      lastAnchor = mapVisible ? undefined : { body: currentView.body, center: pose.target };
    }
    mapOpacity = Number(mapVisible);
    if (nextView && flight) {
      const blend = smoothStep(flight.elapsed / flight.duration);
      mapOpacity = flight.mapOpacity + (Number(nextView.view.kind === 'map') - flight.mapOpacity) * blend;
    }
    const focus = nextView ?? currentView;
    renderer.prioritizePlanetTexture(focus.view.kind === 'planet' ? focus.body.id : undefined);
    renderer.showOrbits(selectedBodyId ?? (lastPlanet ?? planets[0])?.id, mapOpacity);
    renderer.setCamera({ projection: 'perspective', verticalFov: navigationFov, center, ...pose }, elapsedHours);
    if (compactObject && currentView.view.kind === 'central') updateBlackHolePose(pose.position);
    const selectedId = currentView.view.kind === 'map' ? undefined : currentView.body.id;
    drawMarkers(locations, selectedId, pose.position, currentView.body.positionAt(elapsedHours));
    if (nextView || cameraMoving()) invalidate();
    else {
      previousFrame = undefined;
      history = undefined;
      if (clock.playback().playing) {
        // At real-time orbital and rotation speeds, the image barely changes between frames.
        const slowPlayback = clock.playback().rate === 1;
        const interval = slowPlayback ? realtimePlaybackInterval : acceleratedPlaybackInterval;
        const delay = Math.max(0, interval - 8 - (performance.now() - timestamp));
        playbackTimer = window.setTimeout(() => requestUpdate(slowPlayback), delay);
      }
    }
  }

  function updateBlackHolePose(position: Vec3) {
    const inclination = Math.round(90 - Math.abs(camera.latitude) * 180 / Math.PI);
    const distanceKm = Math.round(Math.hypot(
      position[0] - systemCenter[0], position[1] - systemCenter[1], position[2] - systemCenter[2],
    ) * earthRadiusKm);
    if (lastBlackHolePose?.inclination === inclination && lastBlackHolePose.distanceKm === distanceKm) return;
    lastBlackHolePose = { inclination, distanceKm };
    onBlackHolePose(lastBlackHolePose);
  }

  function projectToStage(position: Vec3) {
    const point = renderer.project(position);
    return point && { x: point.x * layout.width - layout.left, y: point.y * layout.height - layout.top };
  }

  function drawMarkers(locations: BodyLocation[], selectedId: string | undefined, observer: Vec3, focus: Vec3) {
    const markers: SkyMarker[] = [];
    const destination = nextView?.view.kind === 'map' ? undefined : nextView?.body.id;
    for (const body of locations) {
      const minorType = minorTypes.get(body.id);
      if (!mapOpacity && minorType && body.id !== destination) continue;
      const moon = moonsById.get(body.id);
      if (moon) {
        const p = simulation.stateAt(elapsedHours).get(moon.parent.id)!.position;
        if (Math.hypot(...p.map((v, i) => observer[i] - v)) > 30 * moon.distanceKm / earthRadiusKm) continue;
      }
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
      const apparentRadius = focalLength / Math.sqrt(Math.max(1, (distance / body.radius) ** 2 - 1));
      const pointOpacity = 1 - smoothStep(clamp((apparentRadius - markerHandoffRadius) / 2, 0, 1));
      const distanceAu = Math.hypot(body.position[0] - focus[0], body.position[1] - focus[1], body.position[2] - focus[2]) / auInSceneUnits;
      markers.push({
        id: body.id, name: body.name, minorType, moon: Boolean(moon), distanceAu: Math.round(distanceAu * 100) / 100,
        selected: mapOpacity > 0 && body.id === (lastPlanet ?? planets[0])?.id, opacity, pointOpacity,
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

  function updateZoom(next: number) {
    reframe = undefined;
    if (goal.zoom !== next) {
      goal.zoom = next;
      notifyZoomLimit(next, false);
    }
    invalidate();
  }

  function reset() {
    if (nextView) return;
    clearPointers();
    if (isMap()) {
      applyMap({ ...defaultMapView, longitude: nearestAngle(mapCamera.longitude, defaultMapView.longitude) });
    } else {
      const initial = currentView?.initialFraming ?? defaultOrbitView;
      goal.longitude = nearestAngle(camera.longitude, initial.longitude);
      goal.latitude = initial.latitude;
      goal.roll = nearestAngle(camera.roll, initial.roll);
      updateZoom(1);
    }
    reframe = { start: { ...camera }, map: { ...mapCamera }, blend: cameraEasing(420) };
  }

  function isMap() {
    return currentView?.view.kind === 'map';
  }

  function notifyZoomLimit(zoom: number, map: boolean) {
    if (zoom <= (map ? mapMinZoom : minZoom)) onZoomLimit('minimum');
    else if (zoom >= (map ? mapMaxZoom : maxZoom)) onZoomLimit('maximum');
    else onZoomLimit(null);
  }

  function applyMap(next: typeof mapCamera) {
    reframe = undefined;
    Object.assign(mapGoal, next);
    notifyZoomLimit(next.zoom, true);
    invalidate();
  }

  function moveMap(factor: number, from?: MapPoint, to = from) {
    const projection = { overviewDistance, width: layout.stageWidth, height: layout.stageHeight, focalLength };
    applyMap(moveOrbitMapCamera(mapGoal, projection, factor, from, to));
  }

  function adjustZoom(direction: -1 | 1) {
    if (travelling || nextView) return;
    const factor = zoomStep ** direction;
    if (isMap()) moveMap(factor);
    else updateZoom(clamp(goal.zoom * factor, minZoom, maxZoom));
  }

  function rotate(dx: number, dy: number) {
    reframe = undefined;
    const { latitude, longitude, roll } = goal;
    const cos = Math.cos(roll), sin = Math.sin(roll);
    const limit = Math.max(orbitLatitudeLimit, Math.abs(latitude));
    goal.longitude = longitude + dx * cos - dy * sin;
    goal.latitude = clamp(latitude + (dx * sin + dy * cos) * (isMap() ? 1 : -1), -limit, limit);
    invalidate();
  }

  function grabCamera() {
    reframe = undefined;
    Object.assign(goal, camera);
    notifyZoomLimit(goal.zoom, isMap());
  }

  stage.addEventListener('wheel', event => {
    const map = isMap();
    if (travelling || nextView || pointers.size || event.ctrlKey || !event.deltaY || contextLost) return;
    event.preventDefault();
    const factor = mapWheelFactor(event, layout.stageHeight);
    if (map) moveMap(factor, mapPoint(stage, event.clientX, event.clientY));
    else updateZoom(clamp(goal.zoom * factor, minZoom, maxZoom));
  }, { passive: false, signal });

  stage.addEventListener('contextmenu', event => {
    if (isMap()) event.preventDefault();
  }, { signal });

  stage.addEventListener('pointerdown', event => {
    if (travelling || nextView || !currentView || contextLost || pointers.size >= 2 || (event.button !== 0 && !(isMap() && event.button === 2))) return;
    const existing = pointers.values().next().value;
    if (existing && (event.pointerType !== 'touch' || existing.type !== 'touch')) return;
    const marker = (event.target as HTMLElement).closest('.marker-label, .marker-dot');
    const pan = Boolean(isMap() && (event.shiftKey || event.button === 2));
    const dragging = !marker || pan;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY, type: event.pointerType, pan, dragging });
    if (pointers.size === 2) {
      if (!existing?.dragging) grabCamera();
      pinch = mapPinch(stage, pointers.values());
      for (const [id, point] of pointers) {
        point.dragging = true;
        stage.setPointerCapture(id);
      }
      input.classList.add('dragging');
    } else if (dragging) {
      grabCamera();
      stage.setPointerCapture(event.pointerId);
      input.classList.add('dragging');
    }
  }, { signal });

  stage.addEventListener('pointermove', event => {
    const point = pointers.get(event.pointerId);
    if (!point) return;
    const dx = event.clientX - point.x;
    const dy = event.clientY - point.y;
    if (!point.dragging) {
      if (Math.hypot(dx, dy) < 5) return;
      stage.setPointerCapture(event.pointerId);
      input.classList.add('dragging');
      point.dragging = true;
      grabCamera();
    }
    const map = isMap();
    point.x = event.clientX;
    point.y = event.clientY;
    if (pinch) {
      const next = mapPinch(stage, pointers.values());
      const factor = next.distance / pinch.distance;
      if (map) moveMap(factor, pinch.midpoint, next.midpoint);
      else updateZoom(clamp(goal.zoom * factor, minZoom, maxZoom));
      pinch = next;
      return;
    }
    if (map && point.pan) {
      moveMap(1, undefined, { x: dx / layout.stageWidth, y: dy / layout.stageHeight });
      return;
    }
    const sensitivity = orbitSensitivity(layout.stageWidth, layout.stageHeight);
    rotate(dx * sensitivity, dy * sensitivity);
  }, { signal });

  function releasePointer(event: PointerEvent) {
    if (event.type === 'lostpointercapture' && event.target !== stage) return;
    if (!pointers.has(event.pointerId)) return;
    if (event.type !== 'pointerup' || !pinch) {
      clearPointers();
      return;
    }
    pointers.delete(event.pointerId);
    pinch = undefined;
  }

  window.addEventListener('pointerup', releasePointer, { signal });
  window.addEventListener('pointercancel', releasePointer, { signal });
  stage.addEventListener('lostpointercapture', releasePointer, { signal });

  input.addEventListener('keydown', event => {
    if (travelling || nextView || pointers.size || event.ctrlKey || event.metaKey) return;
    const map = isMap();
    const pan = map && event.shiftKey;
    const direction = arrowPan(event.key, pan ? undefined : orbitStep);
    if (pan && direction) {
      event.preventDefault();
      moveMap(1, undefined, direction);
      return;
    }
    if (event.key === '+' || event.key === '=' || event.key === '-') {
      event.preventDefault();
      adjustZoom(event.key === '-' ? -1 : 1);
      return;
    }
    if (event.key === 'Home') {
      event.preventDefault();
      reset();
      return;
    }
    if (!direction) return;
    event.preventDefault();
    rotate(-direction.x, direction.y);
  }, { signal });

  canvas.addEventListener('webglcontextlost', () => {
    contextLost = true;
    clearPointers();
    suspend();
    finishFlight();
  }, { signal });
  canvas.addEventListener('webglcontextrestored', () => {
    contextLost = false;
    lastBlackHolePose = undefined;
    invalidate();
  }, { signal });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      clearPointers();
      suspend();
      finishFlight();
    } else invalidate();
  }, { signal });
  motionPreference.addEventListener('change', invalidate, { signal });
  function updateLayout() {
    layoutDirty = true;
    invalidate();
  }
  const unsubscribe = clock.subscribe(invalidate);
  const observer = new ResizeObserver(updateLayout);
  observer.observe(canvas);
  observer.observe(stage);
  window.addEventListener('resize', updateLayout, { passive: true, signal });
  window.addEventListener('scroll', updateLayout, { passive: true, signal });

  return {
    requestView(view: ObservationView) {
      const body = view.kind === 'planet' ? targets.find(planet => planet.id === view.planet.id)
        : view.kind === 'central' && view.bodyId ? centralTargets.find(target => target.id === view.bodyId) : centralTargets[0];
      if (!body) return;
      const requested = nextView ?? currentView;
      if (requested?.view.kind === view.kind && requested.body === body) return;
      reframe = undefined;
      if (isMap() && !nextView) Object.assign(mapGoal, mapCamera);
      let initialFraming = view.kind === 'planet' ? initialPlanetFraming(view.planet, body) : defaultCentralView;
      const approach = view.kind !== 'map' && Boolean(lastPose);
      if (approach && lastPose) {
        const target = body.positionAt(elapsedHours);
        initialFraming = {
          ...initialFraming, ...framingFromCamera(lastPose, target),
          zoom: view.kind === 'central' ? centralCamera.zoom : lastPlanet === view.planet ? planetCamera.zoom : initialFraming.zoom,
        };
      }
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
        clearPointers();
        suspend();
        finishFlight();
      }
    },
    setSelectedBody(id: string | undefined) {
      if (selectedBodyId === id) return;
      selectedBodyId = id;
      if (isMap()) invalidate();
    },
    setTravelling(next: boolean) {
      travelling = next;
      if (travelling) {
        clearPointers();
        grabCamera();
      }
    },
    adjustZoom,
    setDiskInclination(inclination: number) {
      if (!compactObject || currentView?.view.kind !== 'central' || nextView) return;
      clearPointers();
      const latitude = (90 - inclination) * Math.PI / 180;
      goal.latitude = (goal.latitude > 0 ? 1 : -1) * Math.min(latitude, orbitLatitudeLimit);
      goal.roll = nearestAngle(camera.roll, 0);
      reframe = { start: { ...camera }, map: { ...mapCamera }, blend: cameraEasing(360) };
      invalidate();
    },
    reset,
    dispose() {
      unsubscribe();
      listeners.abort();
      clearPointers();
      observer.disconnect();
      suspend();
    },
  };
}
