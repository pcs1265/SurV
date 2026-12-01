import { useEffect, useRef, useState } from 'react';
import { PlanetViewport } from './PlanetViewport';
import { FullscreenButton } from './FullscreenButton';
import type { ObservationView } from './viewport-controls';
import { planetPhysicalMetrics, type Planet } from './planets';
import { orionSystem, type StarSystem } from './galaxy';
import { GalaxyMap } from './GalaxyMap';
import { PlanetPreview } from './PlanetPreview';
import { readRoute, systemHref, type Route } from './navigation';
import { gases } from './atmosphere';
import { orbitalPeriodHours } from './stellar-system';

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
          ['공전 주기', `${number.format(Math.round(orbitalPeriodHours(orbit, system.star.massSolar) / 24))}일`],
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

function StarDetails({ system }: { system: StarSystem }) {
  const { star, luminosity } = system;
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
  if (route.page === 'observe-star') return { system: route.system, view: { kind: 'star' } };
  return null;
}

function Catalog({ system }: { system: StarSystem }) {
  const { star, planets } = system;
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

function Observation({ system, view, active }: { system: StarSystem; view: ObservationView; active: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  return (
    <div className="observation" hidden={!active}>
      <div className="space-background" aria-hidden="true"><canvas ref={canvas} id="space-canvas" /></div>
      <PlanetViewport system={system} view={view} canvas={canvas} active={active}
        onSelectBody={id => {
          window.location.hash = systemHref(system, id === system.star.id ? 'star/observe' : `planet/${id}`);
        }} />
    </div>
  );
}

export function App() {
  const [route, setRoute] = useState(readRoute);
  const [selectedSystem, setSelectedSystem] = useState(route.page === 'galaxy' ? orionSystem : route.system);
  const [observation, setObservation] = useState(() => requestedView(route));
  const [visitedGalaxy, setVisitedGalaxy] = useState(route.page === 'galaxy');
  const main = useRef<HTMLElement>(null);
  const focusPage = useRef(false);
  const inGalaxy = route.page === 'galaxy';
  const system = inGalaxy ? selectedSystem : route.system;
  const viewing = route.page === 'map' || route.page === 'observe' || route.page === 'observe-star';
  const scrollPanel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const changeRoute = () => {
      const next = readRoute();
      focusPage.current = true;
      setRoute(next);
      if (next.page === 'galaxy') setVisitedGalaxy(true);
      else setSelectedSystem(next.system);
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
        : route.page === 'star' ? ' 항성 정보'
        : route.page === 'observe' || route.page === 'observe-star' ? ' 관측' : '';
      document.title = `${heading.textContent}${section} · 성간 항로`;
    }
    if (!focusPage.current) return;
    focusPage.current = false;
    if (scrollPanel.current) scrollPanel.current.scrollTop = 0;
    heading?.focus({ preventScroll: true });
  }, [route]);

  return (
    <>
      <div className="app-rail">
        <a className="brand" href="#galaxy" aria-label="성간 항로"><span className="brand-mark" aria-hidden="true" /><strong>성간 항로</strong></a>
        <nav className="main-nav" aria-label="주 메뉴">
          <a href="#galaxy" aria-current={inGalaxy ? 'page' : undefined}><span className="nav-glyph nav-glyph--galaxy" aria-hidden="true" />은하 지도</a>
          <a href={systemHref(system)} data-active={!inGalaxy && route.page !== 'map'}
            aria-current={route.page === 'catalog' ? 'page' : undefined}><span className="nav-glyph nav-glyph--system" aria-hidden="true" />항성계</a>
          <a href={systemHref(system, 'orbits')} aria-current={route.page === 'map' ? 'page' : undefined}><span className="nav-glyph nav-glyph--orbit" aria-hidden="true" />궤도 지도</a>
        </nav>
      </div>
      <header className="topbar">
        <div className="app-location">
          <strong>성간 항로</strong>
          <span>{inGalaxy ? '은하 지도' : `${system.name} 항성계`}</span>
        </div>
        <FullscreenButton />
      </header>

      <main ref={main} className="app-main">
        {visitedGalaxy && <GalaxyMap active={inGalaxy} selected={selectedSystem} onSelect={setSelectedSystem} />}
        {observation && <Observation key={observation.system.id} {...observation} active={viewing} />}
        {!inGalaxy && !viewing && (
          <div className="app-scroll" ref={scrollPanel}>
            {route.page === 'catalog' && <Catalog system={route.system} />}
            {(route.page === 'details' || route.page === 'star') && (
              <div className="content dossier">
                <nav className="breadcrumbs" aria-label="현재 위치">
                  <a href="#galaxy">은하 지도</a><span aria-hidden="true">/</span>
                  <a href={systemHref(system)}>{system.name} 항성계</a>
                  {route.page === 'details' && (
                    <><span aria-hidden="true">/</span><a href={systemHref(system, `planet/${route.planet.id}`)}>{route.planet.name} 관측</a></>
                  )}
                </nav>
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
                    <div className="dossier-header">
                      <div>
                        <p className="eyebrow">중심 항성</p>
                        <h1 data-page-heading tabIndex={-1}>{system.star.name}</h1>
                        <p className="type-label">{system.star.type}</p>
                      </div>
                      <a className="details-link" href={systemHref(system, 'star/observe')}>항성 관측</a>
                    </div>
                    <StarDetails system={system} />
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
