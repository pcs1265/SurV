import { useEffect, useRef, useState } from 'react';
import { PlanetViewport } from './PlanetViewport';
import { FullscreenButton } from './FullscreenButton';
import type { ObservationView } from './viewport-controls';
import { planetPhysicalMetrics, type Planet } from './planets';
import { orionSystem, type StarSystem } from './galaxy';
import { GalaxyMap } from './GalaxyMap';
import { PlanetPreview } from './PlanetPreview';
import { BlackHolePreview } from './BlackHolePreview';
import { centralHref, readRoute, systemHref, type Route } from './navigation';
import { gases } from './atmosphere';
import { orbitalPeriodHours } from './stellar-system';
import type { SpaceRenderer } from './space-renderer';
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

function requestedView(route: Route): { system: StarSystem; view: ObservationView } | null {
  if (route.page === 'observe') return { system: route.system, view: { kind: 'planet', planet: route.planet } };
  if (route.page === 'map') return { system: route.system, view: { kind: 'map' } };
  if (route.page === 'observe-central') return { system: route.system, view: { kind: 'central' } };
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
  const [route, setRoute] = useState(readRoute);
  const [selectedSystem, setSelectedSystem] = useState(route.page === 'galaxy' ? orionSystem : route.system);
  const [observation, setObservation] = useState(() => requestedView(route));
  const canvas = useRef<HTMLCanvasElement>(null);
  const [renderer, setRenderer] = useState<SpaceRenderer>();
  const [available, setAvailable] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [travelling, setTravelling] = useState(false);
  const main = useRef<HTMLElement>(null);
  const focusPage = useRef(false);
  const inGalaxy = route.page === 'galaxy';
  const system = inGalaxy ? selectedSystem : route.system;
  const viewing = route.page === 'map' || route.page === 'observe' || route.page === 'observe-central';
  const central = system.blackHole ?? system.star;
  const scrollPanel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const target = canvas.current!;
    const listeners = new AbortController();
    let renderer: SpaceRenderer | undefined;
    const { signal } = listeners;
    target.addEventListener('webglcontextlost', event => {
      event.preventDefault();
      setAvailable(false);
      setUnavailable(true);
    }, { signal });
    target.addEventListener('webglcontextrestored', () => {
      setUnavailable(false);
    }, { signal });

    function showFallback(error: unknown) {
      if (signal.aborted) return;
      console.warn('Space renderer is unavailable', error);
      setAvailable(false);
      setUnavailable(true);
    }

    void import('./space-renderer').then(({ createSpaceRenderer }) => {
      if (signal.aborted) return;
      renderer = createSpaceRenderer(target, {
        onFlight: setTravelling,
        onFrame: () => setAvailable(true),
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
    renderer?.setDestination(inGalaxy ? 'galaxy' : viewing ? system : null);
  }, [renderer, inGalaxy, viewing, system]);

  useEffect(() => {
    const changeRoute = () => {
      const next = readRoute();
      focusPage.current = true;
      setRoute(next);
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
    const heading = main.current?.querySelector<HTMLElement>(
      '.observation:not([hidden]) [data-page-heading], .galaxy-screen:not([hidden]) [data-page-heading], .app-scroll [data-page-heading]',
    );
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
  }, [route]);

  return (
    <>
      <header className="topbar">
        <a className="brand" href="#galaxy" aria-label="성간 항로"><span className="brand-mark" aria-hidden="true" /><strong>성간 항로</strong></a>
        <nav className="flight-path" aria-label="탐색 경로">
          <a href="#galaxy" aria-current={inGalaxy ? 'page' : undefined}>은하</a>
          {!inGalaxy && (
            <>
              <span aria-hidden="true">/</span>
              <a href={system.blackHole ? centralHref(system) : systemHref(system, 'orbits')}
                aria-current={route.page === 'map' || (system.blackHole && route.page === 'central') ? 'page' : undefined}>
                {system.name}
              </a>
              {route.page !== 'map' && !(system.blackHole && route.page === 'central') && (
                <>
                  <span aria-hidden="true">/</span>
                  <a href={route.page === 'observe' || route.page === 'details' ? systemHref(system, `planet/${route.planet.id}`)
                    : route.page === 'observe-central' ? centralHref(system, true)
                    : route.page === 'central' ? centralHref(system) : systemHref(system)}
                    aria-current={route.page === 'details' ? undefined : 'page'}>
                    {route.page === 'observe' || route.page === 'details' ? route.planet.name
                      : route.page === 'observe-central' ? (system.blackHole ? '관측' : central.name)
                      : route.page === 'central' ? central.name : '행성 목록'}
                  </a>
                  {route.page === 'details' && <span className="path-detail" aria-current="page">정보</span>}
                </>
              )}
            </>
          )}
        </nav>
        <div className="header-tools">
          <details className="sky-credit">
            <summary className="data-credit" aria-label="Gaia EDR3 관측 자료 및 라이선스">Gaia EDR3</summary>
            <div className="sky-credit-panel">
              <p>ESA/Gaia/DPAC · A. Moitinho</p>
              <p>4K 전천 가시광 지도를 WebP로 압축해 오리온 기준 시야에 투영했습니다. 다른 위치는 관측 지도를 참고한 3D 재구성입니다.</p>
              <p>
                <a href="https://sci.esa.int/web/gaia/-/the-colour-of-the-sky-from-gaia-s-early-data-release-3-equirectangular-projection"
                  target="_blank" rel="noopener">ESA 관측 자료</a>
                {' · '}
                <a href="https://creativecommons.org/licenses/by-sa/3.0/igo/" target="_blank" rel="noopener">CC BY-SA 3.0 IGO</a>
              </p>
            </div>
          </details>
          <FullscreenButton />
        </div>
      </header>

      <main ref={main} className="app-main">
        <div className="space-background" aria-hidden="true" hidden={!inGalaxy && !viewing}>
          <canvas id="space-canvas" ref={canvas} data-ready={available} />
        </div>
        <GalaxyMap active={inGalaxy} selected={selectedSystem} onSelect={setSelectedSystem}
          renderer={renderer} frameReady={available} travelling={travelling} />
        {observation && (
          <div className="observation" hidden={!viewing}>
            <PlanetViewport key={observation.system.id} {...observation} canvas={canvas} active={viewing}
              renderer={renderer} available={available} unavailable={unavailable} travelling={travelling}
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
