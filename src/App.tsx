import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { PlanetViewport } from './PlanetViewport';
import { FullscreenButton } from './FullscreenButton';
import type { ObservationView } from './viewport-controls';
import { clamp, planetPhysicalMetrics, type Planet } from './planets';
import { orionSystem, type StarSystem } from './galaxy';
import { GalaxyMap } from './GalaxyMap';
import { PlanetPreview } from './PlanetPreview';
import { BlackHolePreview } from './BlackHolePreview';
import { centralHref, readRoute, systemHref, type Route } from './navigation';
import { gases } from './atmosphere';
import { orbitalPeriodHours } from './stellar-system';
import type { SpaceDestination, SpaceRenderer } from './space-renderer';
import { smoothStep } from './camera-motion';
import { criticalImpact, diskInnerRadius, eventHorizonKm } from './black-hole';

const number = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 3 });

function Metrics({ entries }: { entries: [string, string][] }) {
  return (
    <dl className="metrics">
      {entries.map(([label, value]) => (
        <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
      ))}
    </dl>
  );
}

function PlanetDetails({ planet, system }: { planet: Planet; system: StarSystem }) {
  const { gravityEarth, density, equilibriumTemperatureK } = planetPhysicalMetrics(planet, system.luminosity);
  const { atmosphere, orbit, spin } = planet;
  const isGasGiant = planet.appearance.terrain === 'gas';
  const rotationSense = spin.tiltDegrees > 90 ? '역행' : '순행';
  return (
    <div className="detail-grid">
      <section className="detail-panel">
        <h2>물리 특성</h2>
        <Metrics entries={[
          [isGasGiant ? '구름층 반지름' : '반지름', `${number.format(planet.radiusKm)} km`],
          ['질량', `지구의 ${number.format(planet.massEarth)}배`],
          ['평균 밀도', `${density.toFixed(2)} g/cm³`],
          [isGasGiant ? '구름층 중력' : '표면 중력', `${gravityEarth.toFixed(2)} g`],
          ['평균 기온', `${number.format(planet.temperatureC)} °C`],
          ['복사 평형 온도', `${Math.round(equilibriumTemperatureK)} K`],
          ['본드 반사율', `${number.format(100 * planet.bondAlbedo)}%`],
        ]} />
      </section>
      <section className="detail-panel">
        <h2>자전과 공전</h2>
        <Metrics entries={[
          ['자전 주기', `${number.format(spin.periodHours)}시간 · ${rotationSense}`],
          ['자전축 기울기', `${spin.tiltDegrees}°`],
          ['공전 주기', `${number.format(Math.round(orbitalPeriodHours(orbit, (system.blackHole ?? system.star).massSolar) / 24))}일`],
          ['궤도 긴반지름', `${orbit.semiMajorAxisAu} AU`],
          ['궤도 이심률', String(orbit.eccentricity)],
          ['궤도 경사', `${orbit.inclinationDegrees}°`],
          ['승교점 경도', `${orbit.ascendingNodeDegrees}°`],
          ['근일점 편각', `${orbit.periapsisDegrees}°`],
        ]} />
      </section>
      <section className="detail-panel">
        <h2>대기 조성</h2>
        <Metrics entries={[
          [isGasGiant ? '구름층 기준 압력' : '지표 기압', `${atmosphere.pressureBar} bar`],
          ...atmosphere.composition.map(({ gas, percent }): [string, string] => {
            const { name, formula } = gases[gas];
            return [`${name} · ${formula}`, `${number.format(percent)}%`];
          }),
        ]} />
      </section>
      <section className="detail-panel">
        <h2>확인된 자원</h2>
        <ul className="resources">
          {planet.resources.map(resource => <li key={resource}>{resource}</li>)}
        </ul>
      </section>
    </div>
  );
}

function CentralDetails({ system }: { system: StarSystem }) {
  const { star, blackHole, luminosity } = system;
  if (blackHole) {
    const horizon = eventHorizonKm(blackHole);
    return (
      <div className="detail-grid black-hole-details">
        <section className="detail-panel">
          <h2>물리 특성</h2>
          <Metrics entries={[
            ['질량', `태양의 ${number.format(blackHole.massSolar)}배`],
            ['사건의 지평선 반지름', `${number.format(horizon)} km`],
            ['원거리 그림자 기준 반지름', `${number.format(horizon * criticalImpact)} km`],
            ['강착원반 안쪽 반지름', `${number.format(horizon * diskInnerRadius)} km`],
            ['강착원반 바깥 반지름', `${number.format(horizon * blackHole.diskOuterRadius)} km`],
          ]} />
        </section>
        <section className="detail-panel">
          <h2>관측 포인트</h2>
          <dl className="black-hole-guide">
            <div><dt>그림자와 빛의 고리</dt><dd>빛을 포획하는 영역이 사건의 지평선보다 큰 그림자로 보입니다. 멀리 있는 별빛과 원반 뒷면의 빛은 중심을 돌아 고리와 호를 이룹니다.</dd></div>
            <div><dt>강착원반의 밝기 차이</dt><dd>관측자에게 다가오는 쪽이 더 밝게 보입니다. 정면과 측면을 바꿔 보며 고리의 모양과 밝기 차이를 비교할 수 있습니다.</dd></div>
          </dl>
        </section>
      </div>
    );
  }
  return (
    <section className="detail-panel">
      <h2>항성 특성</h2>
      <Metrics entries={[
        ['항성 유형', star.type],
        ['나이', `${number.format(star.ageGyr * 10)}억 년`],
        ['질량', `태양의 ${star.massSolar}배`],
        ['반지름', `태양의 ${star.radiusSolar}배`],
        ['광도', `태양의 ${luminosity.toFixed(2)}배`],
        ['광구 유효 온도', `${number.format(star.temperatureK)} K`],
        ['자전 주기', `${number.format(star.photosphere.spin.periodHours / 24)}일`],
        ['자전축 기울기', `${star.photosphere.spin.tiltDegrees}°`],
      ]} />
    </section>
  );
}

function requestedView(route: Route): { route: Route; system: StarSystem; view: ObservationView } | null {
  if (route.page === 'observe') return { route, system: route.system, view: { kind: 'planet', planet: route.planet } };
  if (route.page === 'map') return { route, system: route.system, view: { kind: 'map' } };
  if (route.page === 'observe-central') return { route, system: route.system, view: { kind: 'central' } };
  return null;
}

function Catalog({ system }: { system: StarSystem }) {
  const { star, planets } = system;
  if (!star) return null;
  return (
    <div className="content catalog">
      <div className="catalog-header">
        <div>
          <h1 data-page-heading tabIndex={-1}>{system.name} 항성계</h1>
          <p className="catalog-intro">{system.architecture} · 행성 {planets.length}개</p>
        </div>
        <a className="details-link" href={systemHref(system, 'orbits')}>궤도 지도 열기</a>
      </div>
      <section aria-labelledby="catalog-title">
        <div className="section-heading">
          <h2 id="catalog-title">행성 목록</h2>
        </div>
        <ul className="planet-list">
          {planets.map(entry => (
            <li key={entry.id}>
              <a className={`planet-card planet-card--${entry.appearance.terrain}`} href={systemHref(system, `planet/${entry.id}`)}>
                <div className="card-visual">
                  <span className="planet-code">{entry.code}</span>
                  <PlanetPreview planet={entry} />
                </div>
                <div className="card-label">
                  <strong>{entry.name}</strong>
                  <small>{entry.type}</small>
                </div>
              </a>
            </li>
          ))}
        </ul>
      </section>
      <a className="star-link" href={systemHref(system, 'star/observe')}>
        <span className="star-icon" aria-hidden="true" />
        <span><strong>{star.name}</strong><small>중심 항성 · {star.type}</small></span>
      </a>
    </div>
  );
}

export function App() {
  const [requestedRoute, setRequestedRoute] = useState(readRoute);
  const [displayedRoute, setDisplayedRoute] = useState(requestedRoute);
  const [selectedSystem, setSelectedSystem] = useState(requestedRoute.page === 'galaxy' ? orionSystem : requestedRoute.system);
  const [observation, setObservation] = useState(() => requestedView(requestedRoute));
  const canvas = useRef<HTMLCanvasElement>(null);
  const flightMarker = useRef<HTMLSpanElement>(null);
  const [renderer, setRenderer] = useState<SpaceRenderer>();
  const [presentedScene, setPresentedScene] = useState<SpaceDestination>(null);
  const [failedSystem, setFailedSystem] = useState<StarSystem>();
  const [unavailable, setUnavailable] = useState(false);
  const [travelling, setTravelling] = useState(false);
  const main = useRef<HTMLElement>(null);
  const flightPath = useRef<HTMLElement>(null);
  const focusPage = useRef(false);
  const nextObservation = requestedView(requestedRoute);
  const openingGalaxy = requestedRoute.page === 'galaxy';
  const waitingForObservation = Boolean(nextObservation && presentedScene !== nextObservation.system
    && !unavailable && failedSystem !== nextObservation.system && !requestedView(displayedRoute));
  const waitingForGalaxy = openingGalaxy && presentedScene !== null && presentedScene !== 'galaxy'
    && Boolean(requestedView(displayedRoute));
  const route = waitingForObservation || waitingForGalaxy ? displayedRoute : requestedRoute;
  const inGalaxy = route.page === 'galaxy';
  const system = inGalaxy ? selectedSystem : route.system;
  const viewing = Boolean(requestedView(route));
  const available = presentedScene !== null;
  const destination = openingGalaxy ? 'galaxy' : nextObservation?.system ?? null;
  const central = system.blackHole ?? system.star;
  const scrollPanel = useRef<HTMLDivElement>(null);
  const pathRoute = travelling && inGalaxy ? observation?.route ?? route : route;
  const pathSystem = pathRoute.page === 'galaxy' ? selectedSystem : pathRoute.system;
  const pathCentral = pathSystem.blackHole ?? pathSystem.star;

  useEffect(() => {
    const target = canvas.current!;
    const listeners = new AbortController();
    let renderer: SpaceRenderer | undefined;
    const { signal } = listeners;
    target.addEventListener('webglcontextlost', event => {
      event.preventDefault();
      setPresentedScene(null);
      setUnavailable(true);
    }, { signal });
    target.addEventListener('webglcontextrestored', () => {
      setUnavailable(false);
    }, { signal });

    function showFallback(error: unknown) {
      if (signal.aborted) return;
      console.warn('Space renderer is unavailable', error);
      setPresentedScene(null);
      setUnavailable(true);
    }

    void import('./space-renderer').then(({ createSpaceRenderer }) => {
      if (signal.aborted) return;
      renderer = createSpaceRenderer(target, {
        onFlight: setTravelling,
        onFlightProgress: progress => {
          const localOpacity = smoothStep(clamp((progress - .27) / .48, 0, 1));
          const statusOpacity = smoothStep(Math.min(1, Math.min(progress, 1 - progress) * 7));
          main.current?.style.setProperty('--local-hud-opacity', String(localOpacity));
          main.current?.style.setProperty('--flight-status-opacity', String(statusOpacity));
          flightPath.current?.style.setProperty('--local-hud-opacity', String(localOpacity));
        },
        onFlightMarker: marker => {
          const element = flightMarker.current;
          if (!element) return;
          element.hidden = !marker;
          if (!marker) return;
          element.style.transform = `translate(${marker.x}px, ${marker.y}px) translate(-50%, -50%)`;
          element.style.opacity = String(marker.opacity);
          element.style.setProperty('--ring-opacity', String(marker.ringOpacity));
        },
        onFrame: setPresentedScene,
        onError: showFallback,
      });
      setRenderer(renderer);
    }).catch(showFallback);

    return () => {
      listeners.abort();
      renderer?.dispose();
    };
  }, []);

  useEffect(() => {
    renderer?.setDestination(destination);
    if (!destination) setPresentedScene(null);
  }, [renderer, destination]);

  useEffect(() => {
    if (presentedScene === 'galaxy') {
      // Prime the viewport module while the galaxy map is already usable.
      void import('./viewport-controls').catch(() => {});
    }
  }, [presentedScene]);

  useLayoutEffect(() => {
    if (route !== displayedRoute) setDisplayedRoute(route);
  }, [route, displayedRoute]);

  useEffect(() => {
    const changeRoute = () => {
      const next = readRoute();
      focusPage.current = true;
      setRequestedRoute(next);
      if (next.page !== 'galaxy') setSelectedSystem(next.system);
      const destination = requestedView(next);
      if (destination) {
        setObservation(previous => {
          if (destination.system !== previous?.system || destination.view.kind !== previous.view.kind) return destination;
          if (destination.view.kind === 'planet' && previous.view.kind === 'planet' && destination.view.planet !== previous.view.planet) {
            return destination;
          }
          return previous;
        });
      }
    };
    window.addEventListener('hashchange', changeRoute);
    return () => window.removeEventListener('hashchange', changeRoute);
  }, []);

  useEffect(() => {
    const sectionSelector = inGalaxy ? '.galaxy-screen' : viewing ? '.observation' : '.app-scroll';
    const heading = main.current?.querySelector<HTMLElement>(`${sectionSelector} [data-page-heading]`);
    if (heading) {
      const section = route.page === 'details' ? ' 행성 정보'
        : route.page === 'central' ? ` ${route.system.blackHole ? '블랙홀 정보' : '항성 정보'}`
        : route.page === 'observe' || route.page === 'observe-central' ? ' 관측' : '';
      document.title = `${heading.textContent}${section} · 성간 항로`;
    }
    if (!focusPage.current) return;
    focusPage.current = false;
    if (scrollPanel.current) scrollPanel.current.scrollTop = 0;
    heading?.focus({ preventScroll: true });
  }, [route, inGalaxy, viewing]);

  return (
    <>
      <header className="topbar">
        <a className="brand" href="#galaxy" aria-label="성간 항로"><span className="brand-mark" aria-hidden="true" /><strong>성간 항로</strong></a>
        <nav ref={flightPath} className="flight-path" data-flight={travelling} aria-label="탐색 경로">
          <a href="#galaxy" aria-current={inGalaxy ? 'page' : undefined}>은하</a>
          {pathRoute.page !== 'galaxy' && (
            <span className="flight-path-detail" inert={inGalaxy}>
              <span aria-hidden="true">/</span>
              <a href={pathSystem.blackHole ? centralHref(pathSystem) : systemHref(pathSystem, 'orbits')}
                aria-current={pathRoute.page === 'map' || (pathSystem.blackHole && pathRoute.page === 'central') ? 'page' : undefined}>
                {pathSystem.name}
              </a>
              {pathRoute.page !== 'map' && !(pathSystem.blackHole && pathRoute.page === 'central') && (
                <>
                  <span aria-hidden="true">/</span>
                  <a href={pathRoute.page === 'observe' || pathRoute.page === 'details' ? systemHref(pathSystem, `planet/${pathRoute.planet.id}`)
                    : pathRoute.page === 'observe-central' ? centralHref(pathSystem, true)
                    : pathRoute.page === 'central' ? centralHref(pathSystem) : systemHref(pathSystem)}
                    aria-current={pathRoute.page === 'details' ? undefined : 'page'}>
                    {pathRoute.page === 'observe' || pathRoute.page === 'details' ? pathRoute.planet.name
                      : pathRoute.page === 'observe-central' ? (pathSystem.blackHole ? '관측' : pathCentral.name)
                      : pathRoute.page === 'central' ? pathCentral.name : '행성 목록'}
                  </a>
                  {pathRoute.page === 'details' && <span className="path-detail" aria-current="page">정보</span>}
                </>
              )}
            </span>
          )}
        </nav>
        <div className="header-tools">
          <details className="sky-credit">
            <summary className="data-credit" aria-label="은하 모델과 관측 데이터 출처">은하 정보</summary>
            <div className="sky-credit-panel">
              <p>Hipparcos 별과 별 형성 영역은 관측 시차로 3D 위치를 계산했습니다. 은하 전체의 별빛과 먼지는 공간 밀도와 시선 방향의 흡수로 계산합니다.</p>
              <p>
                <a href="https://vizier.cfa.harvard.edu/viz-bin/VizieR?-source=I/311/hip2" target="_blank" rel="noopener">Hipparcos · van Leeuwen (2007)</a>
                {' · '}
                <a href="https://vizier.cfa.harvard.edu/viz-bin/VizieR?-source=J/ApJ/885/131/table1" target="_blank" rel="noopener">별 형성 영역 · Reid 외 (2019)</a>
              </p>
            </div>
          </details>
          <FullscreenButton />
        </div>
      </header>

      <main ref={main} className="app-main" data-flight={travelling}>
        <div className="space-background" aria-hidden="true" hidden={!destination}>
          <canvas id="space-canvas" ref={canvas} data-ready={available} />
          <span ref={flightMarker} className="scale-flight-marker" hidden />
        </div>
        <div className="flight-status scale-flight-status" role="status">{travelling ? '비행 중' : ''}</div>
        <GalaxyMap active={inGalaxy || openingGalaxy} pending={waitingForGalaxy}
          selected={selectedSystem} onSelect={setSelectedSystem}
          renderer={renderer} frameReady={available} travelling={travelling} />
        {observation && (
          <div className="observation" hidden={!nextObservation && !viewing} data-pending={waitingForObservation} inert={waitingForObservation || travelling}>
            <PlanetViewport key={observation.system.id} system={observation.system} view={observation.view} canvas={canvas} active={Boolean(nextObservation)}
              renderer={renderer} available={available} frameReady={presentedScene === observation.system}
              unavailable={unavailable} travelling={travelling} onMountFailed={setFailedSystem}
              onSelectBody={id => {
                const { system } = observation;
                window.location.hash = id === (system.blackHole ?? system.star).id
                  ? centralHref(system, true) : systemHref(system, `planet/${id}`);
              }} />
          </div>
        )}
        {!inGalaxy && !viewing && (
          <div className="app-scroll" ref={scrollPanel}>
            {route.page === 'catalog' && <Catalog key={system.id} system={route.system} />}
            {(route.page === 'details' || route.page === 'central') && (
              <div className="content dossier" key={route.page === 'details' ? `${system.id}/planet/${route.planet.id}` : centralHref(system)}>
                {route.page === 'details' ? (
                  <>
                    <div className="dossier-header">
                      <div>
                        <p className="eyebrow">행성 정보 · {route.planet.code}</p>
                        <h1 data-page-heading tabIndex={-1}>{route.planet.name}</h1>
                        <p className="type-label">{route.planet.type}</p>
                        <p className="summary">{route.planet.description}</p>
                      </div>
                      <PlanetPreview className="dossier-planet" planet={route.planet} />
                    </div>
                    <PlanetDetails planet={route.planet} system={system} />
                  </>
                ) : (
                  <>
                    <div className={`dossier-header${system.blackHole ? ' black-hole-dossier' : ''}`}>
                      <div>
                        <p className={system.blackHole ? 'planet-code' : 'eyebrow'}>{system.blackHole ? system.code : '중심 항성'}</p>
                        <h1 data-page-heading tabIndex={-1}>{central.name}</h1>
                        <p className="type-label">{central.type}</p>
                        {system.blackHole && (
                          <>
                            <p className="summary">태양 질량의 {number.format(system.blackHole.massSolar)}배인 가상의 블랙홀입니다. 관측 화면은 비회전 블랙홀과 얇은 강착원반을 모델링합니다.</p>
                            <a className="details-link" href={centralHref(system, true)}>블랙홀 관측</a>
                          </>
                        )}
                      </div>
                      {system.blackHole ? <BlackHolePreview className="black-hole-cover" alt="휘어진 별빛과 강착원반 사이에 보이는 블랙홀 그림자" />
                        : <a className="details-link" href={centralHref(system, true)}>항성 관측</a>}
                    </div>
                    <CentralDetails system={system} />
                  </>
                )}
              </div>
            )}
          </div>
        )}
      </main>
    </>
  );
}
