import type { SpaceRenderer } from './space-renderer';
import type { Vec3 } from './space-scene';
import { clamp, maxZoom, minZoom, planetAppearance, type Planet } from './planets';
import { auInSceneUnits, createStellarLight, earthRadiusKm, orbitPath, planetPosition, star as orionStar, stellarLuminosity } from './stellar-system';
import { approach, approachMap, approachOrbit, cameraBlend, cameraEasing, nearestAngle, orbitLatitudeLimit, orbitSensitivity, orbitStep, smootherStep, smoothStep } from './camera-motion';
import { arrowPan, mapMaxZoom, mapMinZoom, mapPinch, mapPoint, mapWheelFactor, navigationFov, zoomStep, type MapPoint } from './map-motion';
import type { StarSystem } from './galaxy';
import { approachOrbitMapBody, initialOrbitMapView, moveOrbitMapCamera, orbitMapDirection, orbitMapDistance, orbitSystemRadius } from './orbit-map-camera';
import { createBlackHoleScene, diskInclinations } from './black-hole';
import {
  createCameraTransfer, createDirectApproach, createMapReturn,
  directApproachBlend, framingFromCamera, orbitUp, projectedSlope, type FlightPose,
} from './camera-flight';

const defaultOrbitView = { longitude: .43, latitude: .21, roll: 0, zoom: 1 };
const centered: MapPoint = { x: 0, y: 0 };
const millisecondsPerHour = 60 * 60 * 1000;
const markerHandoffRadius = 1.25;
const mapTargetReleasePixels = 48;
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
  selected: boolean;
  opacity: number;
  pointOpacity: number;
}

export type ObservationView =
  | { kind: 'map' }
  | { kind: 'central' }
  | { kind: 'planet'; planet: Planet };

export interface BlackHolePose {
  inclination: number;
  distanceKm: number;
}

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
  renderer: SpaceRenderer,
  canvas: HTMLCanvasElement,
  input: HTMLDivElement,
  system: StarSystem,
  onZoomLimit: (limit: ZoomLimit) => void,
  onMarkers: (markers: SkyMarker[]) => void,
  onViewChange: (view: ObservationView) => void,
  onFlightChange: (view: ObservationView | null) => void,
  onBlackHolePose: (pose: BlackHolePose) => void,
  onApproachPlanet: (id: string) => void,
) {
  const stage = input.parentElement!;
  const listeners = new AbortController();
  const { signal } = listeners;
  const pointers = new Map<number, { x: number; y: number; type: string; pan: boolean; dragging: boolean }>();
  const { star, blackHole, planets } = system;
  const centerBody = blackHole ?? star;
  const centralScene = blackHole ? createBlackHoleScene(blackHole) : createStellarLight(star);
  const compactObject = 'horizonRadius' in centralScene ? centralScene : undefined;
  const systemCenter = centralScene.position;
  const systemRadius = compactObject ? compactObject.horizonRadius * 100
    : orbitSystemRadius(system);
  const catalog = planets.map(planet => {
    let lastHours = 0;
    let position = planetPosition(planet.orbit, 0, centerBody.massSolar);
    return {
      ...planet,
      radius: planet.radiusKm / earthRadiusKm,
      exposure: system.id === 'orion' ? Math.max(1, planet.orbit.semiMajorAxisAu ** 1.65)
        : clamp(.85 * planet.orbit.semiMajorAxisAu ** 2 / system.luminosity, .001, 12),
      positionAt(hours: number) {
        if (lastHours !== hours) {
          position = planetPosition(planet.orbit, hours, centerBody.massSolar);
          lastHours = hours;
        }
        return position;
      },
    };
  });
  const centralTarget: ObservationTarget = {
    id: centerBody.id, name: centerBody.name,
    radius: 'radius' in centralScene ? centralScene.radius : centralScene.horizonRadius * centralScene.diskOuterRadius,
    // The close-up exposure preserves the photosphere's brightness variations.
    exposure: star ? .00008 * stellarLuminosity / system.luminosity * (star.radiusSolar / orionStar.radiusSolar) ** 2 : 1,
    positionAt: () => systemCenter,
  };
  const targets = [...catalog, centralTarget];
  let pinch: ReturnType<typeof mapPinch> | undefined;
  let pendingMapApproach: string | undefined;
  let mapTarget: { id: string; anchor: MapPoint; position: Vec3 } | undefined;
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
  let lastPlanet: Planet | undefined;
  let nextView: RequestedView | undefined;
  let flight: {
    sample: ReturnType<typeof createCameraTransfer>;
    origin?: { body: ObservationTarget; center: Vec3 };
    elapsed: number;
    duration: number;
    mapOpacity: number;
    screenOffset: MapPoint;
    direct: boolean;
    mapPullback?: ReturnType<typeof createMapReturn>['pullback'];
  } | undefined;
  let lastPose: FlightPose | undefined;
  let lastAnchor: { body: ObservationTarget; center: Vec3 } | undefined;
  let active = true;
  let playing = false;
  let travelling = false;
  let contextLost = false;
  let previousTime: number | undefined;
  let previousFrame: number | undefined;
  let elapsedHours = 0;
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
  let lastScreenOffset = centered;

  renderer.setSystem(system, {
    planets: catalog.map(planet => ({
      id: planet.id, appearance: planetAppearance(planet), position: planet.positionAt(0),
      radius: planet.radius, spin: { ...planet.spin, referencePlane: planet.orbit },
    })),
    light: 'irradiance' in centralScene ? centralScene : undefined,
    blackHole: compactObject,
    orbits: catalog.map(planet => ({
      planetId: planet.id, pointsAt: hours => orbitPath(planet.orbit, hours, centerBody.massSolar),
    })),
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

  function invalidate() {
    if (active && currentView && !contextLost && !document.hidden) renderer.requestSystemUpdate(draw);
  }

  function suspend() {
    renderer.cancelSystemUpdate(draw);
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

  function initialPlanetFraming(planet: Planet, body: ObservationTarget) {
    if (system.id === 'orion') return defaultOrbitView;
    const [x, y, z] = body.positionAt(elapsedHours);
    const longitude = Math.atan2(x, -z) + (planet.appearance.seed % 2 === 0 ? .78 : -.78);
    return { ...defaultOrbitView, longitude, latitude: .17 + Math.asin(y / Math.hypot(x, y, z)) * .45 };
  }

  function observationPose({ view, body, initialFraming, approach }: RequestedView, mapFraming = mapCamera): FlightPose {
    if (view.kind === 'map') {
      const { zoom, pivot, longitude, latitude } = mapFraming;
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
        far: Math.max(distance, centerDepth + systemRadius * 1.2), exposure: 1,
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
      const destination = nextView;
      const obstacles = targets.filter(body => body !== lastAnchor?.body
        && (destination.view.kind === 'map' || body !== destination.body))
        .map(body => ({ position: body.positionAt(elapsedHours), radius: body.radius }));
      const direct = mapOpacity === 1 ? destination.approach : undefined;
      const mapReturn = destination.view.kind === 'map'
        ? createMapReturn(lastPose, end, lastAnchor?.center, obstacles) : undefined;
      const sample = mapReturn?.sample ?? (direct ? createDirectApproach(lastPose, end, direct.target, obstacles)
        : createCameraTransfer(lastPose, end, lastAnchor?.center, obstacles));
      flight = {
        sample, direct: Boolean(direct), mapPullback: mapReturn?.pullback,
        origin: lastAnchor, elapsed: 0, mapOpacity, screenOffset: lastScreenOffset,
        duration: 580 + 1350 * Math.min(1, Math.log1p(span / 20) / Math.log1p(auInSceneUnits / 10)),
      };
    } else {
      // A stalled frame must not skip the close zoom and jump straight to the globe.
      flight.elapsed += Math.min(65, delta);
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
    if (!currentView) return;
    if (playing && previousTime !== undefined) {
      // Advance at real-time speed while rendering.
      elapsedHours += Math.min(100, timestamp - previousTime) / millisecondsPerHour;
    }
    previousTime = playing ? timestamp : undefined;
    const delta = timestamp - (previousFrame ?? timestamp - 1000 / 60);
    previousFrame = timestamp;
    if (layoutDirty) {
      resize();
      layoutDirty = false;
    }
    advanceCamera(delta);
    if (locationHours !== elapsedHours) {
      locations = targets.map(({ id, name, radius, positionAt }) => ({ id, name, radius, position: positionAt(elapsedHours) }));
      for (const body of locations) {
        if (body.id !== centerBody.id) renderer.setPlanetPosition(body.id, body.position);
      }
      followMapPlanet();
      locationHours = elapsedHours;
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
    let screenOffset = centered;
    if (nextView && flight) {
      const enteringMap = nextView.view.kind === 'map';
      const progress = flight.elapsed / flight.duration;
      const blend = flight.mapPullback?.(progress) ?? smootherStep(Math.min(1, progress / .68));
      mapOpacity = flight.mapOpacity + (Number(enteringMap) - flight.mapOpacity) * blend;
      const remaining = 1 - (enteringMap ? blend : smootherStep(progress));
      screenOffset = { x: flight.screenOffset.x * remaining, y: flight.screenOffset.y * remaining };
      const screen = flight.direct ? nextView.approach?.screen : undefined;
      if (screen) {
        const slope = projectedSlope(pose, nextView.body.positionAt(elapsedHours));
        if (slope) {
          // Keep the marker in view as the camera travels and turns toward the body.
          const remaining = 1 - directApproachBlend(progress);
          screenOffset = {
            x: screen.x * remaining - slope.x * focalLength / layout.stageWidth,
            y: screen.y * remaining - slope.y * focalLength / layout.stageHeight,
          };
        }
      }
    }
    lastScreenOffset = screenOffset;
    const screenCenter = [
      center[0] + screenOffset.x * layout.stageWidth / layout.width,
      center[1] + screenOffset.y * layout.stageHeight / layout.height,
    ] as const;
    renderer.showOrbits((lastPlanet ?? planets[0])?.id, mapOpacity);
    renderer.setCamera({ projection: 'perspective', verticalFov: navigationFov, center: screenCenter, ...pose }, elapsedHours);
    if (compactObject && currentView.view.kind === 'central') updateBlackHolePose(pose.position);
    const selectedId = currentView.view.kind === 'map' ? undefined : currentView.body.id;
    drawMarkers(locations, selectedId, pose.position, currentView.body.positionAt(elapsedHours));
    if (mapVisible && pendingMapApproach && !cameraMoving()) {
      const planet = pendingMapApproach;
      pendingMapApproach = undefined;
      onApproachPlanet(planet);
    }
    if (playing || nextView || cameraMoving()) invalidate();
    else previousFrame = undefined;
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
        id: body.id, name: body.name, distanceAu: Math.round(distanceAu * 100) / 100,
        selected: mapOpacity > 0 && body.id === (mapTarget?.id ?? (lastPlanet ?? planets[0])?.id), opacity, pointOpacity,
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
      clearMapTarget();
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
    else if (map ? zoom >= mapMaxZoom && !mapTarget : zoom >= maxZoom) onZoomLimit('maximum');
    else onZoomLimit(null);
  }

  function applyMap(next: typeof mapCamera) {
    reframe = undefined;
    Object.assign(mapGoal, next);
    notifyZoomLimit(next.zoom, true);
    invalidate();
  }

  function clearMapTarget() {
    pendingMapApproach = undefined;
    if (!mapTarget) return;
    mapTarget = undefined;
    if (isMap()) notifyZoomLimit(mapGoal.zoom, true);
  }

  function followMapPlanet() {
    const target = mapTarget;
    if (!target) return;
    const position = locations.find(body => body.id === target.id)?.position;
    if (!position || position === target.position) return;
    const previous = target.position;
    const shift = (pivot: Vec3): Vec3 => [
      pivot[0] + (position[0] - previous[0]), pivot[1] + (position[1] - previous[1]), pivot[2] + (position[2] - previous[2]),
    ];
    const next = shift(mapCamera.pivot);
    mapGoal.pivot = mapCamera.pivot === mapGoal.pivot ? next : shift(mapGoal.pivot);
    mapCamera.pivot = next;
    target.position = position;
  }

  function mapPlanetAt(anchor: MapPoint | undefined, markerId: string | undefined) {
    if (!currentView) return;
    const pose = observationPose(currentView);
    let closest: BodyLocation | undefined;
    let closestPixels = Infinity;
    for (const body of locations) {
      if (body.id === centerBody.id) continue;
      const slope = projectedSlope(pose, body.position);
      if (!slope) continue;
      const point = { x: slope.x * focalLength / layout.stageWidth, y: slope.y * focalLength / layout.stageHeight };
      if (Math.abs(point.x) > .5 || Math.abs(point.y) > .5) continue;
      if (body.id === markerId) return body;
      if (!anchor) continue;
      const pixels = Math.hypot((point.x - anchor.x) * layout.stageWidth, (point.y - anchor.y) * layout.stageHeight);
      const distance = Math.hypot(body.position[0] - pose.position[0], body.position[1] - pose.position[1], body.position[2] - pose.position[2]);
      const radius = focalLength * body.radius / Math.max(body.radius, distance);
      if (pixels <= Math.max(18, radius) && pixels < closestPixels) {
        closest = body;
        closestPixels = pixels;
      }
    }
    return closest;
  }

  function moveMap(factor: number, from?: MapPoint, to = from, markerId?: string, pinching = false) {
    pendingMapApproach = undefined;
    const projection = { overviewDistance, width: layout.stageWidth, height: layout.stageHeight, focalLength };
    const previousTarget = mapTarget;
    const movedAway = from && previousTarget && Math.hypot((from.x - previousTarget.anchor.x) * layout.stageWidth,
      (from.y - previousTarget.anchor.y) * layout.stageHeight) > mapTargetReleasePixels;
    const followsTarget = movedAway ? undefined : previousTarget;
    if (factor > 1 && (followsTarget || from)) {
      const locked = followsTarget && locations.find(body => body.id === followsTarget.id);
      const body = locked ?? mapPlanetAt(from, markerId);
      const slope = body && currentView && projectedSlope(observationPose(currentView, mapGoal), body.position);
      if (body && slope) {
        const point = { x: slope.x * focalLength / layout.stageWidth, y: slope.y * focalLength / layout.stageHeight };
        const end = from && to ? { x: point.x + to.x - from.x, y: point.y + to.y - from.y } : point;
        const approach = approachOrbitMapBody(mapGoal, projection, body, factor, point, end);
        const anchor = (locked && !pinching ? followsTarget?.anchor : to) ?? point;
        mapTarget = { id: body.id, position: body.position, anchor };
        applyMap(approach.camera);
        if (approach.ready) pendingMapApproach = body.id;
        return;
      }
    }
    if (pinching && followsTarget && to) followsTarget.anchor = to;
    else clearMapTarget();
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
    clearMapTarget();
    const { latitude, longitude, roll } = goal;
    const cos = Math.cos(roll), sin = Math.sin(roll);
    const limit = Math.max(orbitLatitudeLimit, Math.abs(latitude));
    goal.longitude = longitude + dx * cos - dy * sin;
    goal.latitude = clamp(latitude + (dx * sin + dy * cos) * (isMap() ? 1 : -1), -limit, limit);
    invalidate();
  }

  function grabCamera() {
    reframe = undefined;
    if (isMap()) clearMapTarget();
    Object.assign(goal, camera);
    notifyZoomLimit(goal.zoom, isMap());
  }

  stage.addEventListener('wheel', event => {
    const map = isMap();
    const fine = map && event.shiftKey;
    const delta = event.deltaY || (fine ? event.deltaX : 0);
    if (travelling || nextView || pointers.size || event.ctrlKey || !delta || contextLost) return;
    event.preventDefault();
    const factor = mapWheelFactor(event, layout.stageHeight, delta);
    if (map) {
      const marker = (event.target as Element).closest('.marker-label, .marker-dot');
      const markerId = marker?.closest<HTMLElement>('[data-body-id]')?.dataset.bodyId;
      moveMap(fine ? factor ** .2 : factor, mapPoint(stage, event.clientX, event.clientY), undefined, markerId);
    } else {
      updateZoom(clamp(goal.zoom * factor, minZoom, maxZoom));
    }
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
      if (map) moveMap(factor, pinch.midpoint, next.midpoint, undefined, true);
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
  const observer = new ResizeObserver(updateLayout);
  observer.observe(canvas);
  observer.observe(stage);
  window.addEventListener('resize', updateLayout, { passive: true, signal });
  window.addEventListener('scroll', updateLayout, { passive: true, signal });

  return {
    requestView(view: ObservationView) {
      const body = view.kind === 'planet' ? catalog.find(planet => planet.id === view.planet.id) : centralTarget;
      if (!body) return;
      const requested = nextView ?? currentView;
      if (requested?.view.kind === view.kind && requested.body === body) return;
      if (view.kind === 'planet') renderer.prioritizePlanetTexture(body.id);
      reframe = undefined;
      clearMapTarget();
      if (isMap() && !nextView) Object.assign(mapGoal, mapCamera);
      let initialFraming = view.kind === 'planet' ? initialPlanetFraming(view.planet, body) : defaultCentralView;
      let approach: RequestedView['approach'];
      const fromMap = currentView?.view.kind === 'map' && !nextView;
      if (view.kind !== 'map' && lastPose) {
        const target = body.positionAt(elapsedHours);
        const point = fromMap ? projectToStage(target) : undefined;
        const visible = point && point.x >= 0 && point.x <= layout.stageWidth && point.y >= 0 && point.y <= layout.stageHeight;
        approach = { target, screen: visible ? {
          x: point.x / layout.stageWidth - .5, y: point.y / layout.stageHeight - .5,
        } : undefined };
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
        clearMapTarget();
        clearPointers();
        suspend();
        finishFlight();
      }
    },
    setTravelling(next: boolean) {
      travelling = next;
      if (travelling) {
        clearPointers();
        grabCamera();
      }
    },
    setPlaying(next: boolean) {
      if (playing === next) return;
      playing = next;
      previousTime = undefined;
      invalidate();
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
      listeners.abort();
      clearPointers();
      observer.disconnect();
      suspend();
    },
  };
}
