import { useEffect, useRef, useState } from 'react';
import { PlanetViewport } from './PlanetViewport';
import { planetPhysicalMetrics, planets, type Planet } from './planets';
import { thumbnails } from './thumbnails';
import { gases } from './atmosphere';
import { orbitalPeriodHours, star, stellarLuminosity } from './stellar-system';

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

function PlanetDetails({ planet }: { planet: Planet }) {
  const { gravityEarth, density, equilibriumTemperatureK } = planetPhysicalMetrics(planet);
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
          ['공전 주기', `${number.format(Math.round(orbitalPeriodHours(orbit) / 24))}일`],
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

function StarDetails() {
  return (
    <section className="detail-panel">
      <h2>항성 특성</h2>
      <Metrics entries={[
        ['항성 유형', star.type],
        ['나이', `${number.format(star.ageGyr * 10)}억 년`],
        ['질량', `태양의 ${star.massSolar}배`],
        ['반지름', `태양의 ${star.radiusSolar}배`],
        ['광도', `태양의 ${stellarLuminosity.toFixed(2)}배`],
        ['광구 유효 온도', `${number.format(star.temperatureK)} K`],
        ['자전 주기', `${number.format(star.photosphere.spin.periodHours / 24)}일`],
        ['자전축 기울기', `${star.photosphere.spin.tiltDegrees}°`],
      ]} />
    </section>
  );
}

type Route =
  | { page: 'catalog' }
  | { page: 'map' }
  | { page: 'star' }
  | { page: 'observe' | 'details'; planet: Planet };

type View = { planet: Planet; overview: boolean };

function readRoute(): Route {
  const [page, id, section, extra] = window.location.hash.slice(1).split('/');
  if (page === 'orbits' && !id) return { page: 'map' };
  if (page === 'star' && !id) return { page: 'star' };
  const planet = planets.find(entry => entry.id === id);
  if (page === 'planet' && planet && !extra && (!section || section === 'details')) {
    return { page: section ? 'details' : 'observe', planet };
  }
  return { page: 'catalog' };
}

function planetHref(planet: Planet) {
  return `#planet/${planet.id}`;
}

function Catalog() {
  return (
    <div className="content catalog">
      <div className="catalog-header">
        <div>
          <h1 data-page-heading tabIndex={-1}>오리온 항성계</h1>
          <p className="catalog-intro">행성을 선택해 궤도에서 관측하세요.</p>
        </div>
        <a className="map-card" href="#orbits">
          <span className="map-card-art" aria-hidden="true"><i /><i /><i /></span>
          <span><strong>궤도 지도</strong><small>항성계 전체 보기</small></span>
        </a>
      </div>
      <section aria-labelledby="catalog-title">
        <div className="section-heading">
          <h2 id="catalog-title">행성 목록</h2>
          <span>{planets.length}개 행성</span>
        </div>
        <ul className="planet-list">
          {planets.map(entry => (
            <li key={entry.id}>
              <a className={`planet-card planet-card--${entry.id}`} href={planetHref(entry)}>
                <div className="card-visual">
                  <span className="planet-code">{entry.code}</span>
                  <img src={thumbnails[entry.id]} alt="" width="86" height="86" />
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
      <a className="star-link" href="#star">
        <span className="star-icon" aria-hidden="true" />
        <span><strong>{star.name}</strong><small>중심 항성 · {star.type}</small></span>
      </a>
    </div>
  );
}

export function App() {
  const [route, setRoute] = useState(readRoute);
  const [view, setView] = useState<View | null>(() => {
    if (route.page === 'observe') return { planet: route.planet, overview: false };
    if (route.page === 'map') return { planet: planets[0], overview: true };
    return null;
  });
  const main = useRef<HTMLElement>(null);
  const focusPage = useRef(false);
  const space = useRef<HTMLCanvasElement>(null);
  const viewing = route.page === 'map' || route.page === 'observe';

  useEffect(() => {
    const changeRoute = () => {
      const next = readRoute();
      focusPage.current = true;
      setRoute(next);
      setView(previous => {
        if (next.page === 'observe') {
          if (previous?.planet === next.planet && !previous.overview) return previous;
          return { planet: next.planet, overview: false };
        }
        if (next.page === 'map' && !previous?.overview) {
          return { planet: previous?.planet ?? planets[0], overview: true };
        }
        return previous;
      });
    };
    window.addEventListener('hashchange', changeRoute);
    return () => window.removeEventListener('hashchange', changeRoute);
  }, []);

  useEffect(() => {
    const heading = main.current?.querySelector<HTMLElement>(
      '.observation:not([hidden]) [data-page-heading], .content [data-page-heading]',
    );
    if (heading) {
      const section = route.page === 'details' ? ' 행성 정보' : route.page === 'observe' ? ' 관측' : '';
      document.title = `${heading.textContent}${section} · 성간 항로`;
    }
    if (!focusPage.current) return;
    focusPage.current = false;
    window.scrollTo(0, 0);
    heading?.focus({ preventScroll: true });
  }, [route]);

  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <a className="brand" href="#"><span className="brand-mark" aria-hidden="true" /><strong>성간 항로</strong></a>
          <nav className="main-nav" aria-label="주 메뉴">
            <a href="#" data-active={route.page !== 'map'} aria-current={route.page === 'catalog' ? 'page' : undefined}>탐색</a>
            <a href="#orbits" aria-current={route.page === 'map' ? 'page' : undefined}>궤도 지도</a>
          </nav>
        </div>
      </header>

      <main ref={main} className={viewing ? 'game' : undefined}>
        {view && (
          <div className="observation" hidden={!viewing}>
            <div className="space-background" aria-hidden="true"><canvas ref={space} id="space-canvas" /></div>
            <PlanetViewport view={view} canvas={space} active={viewing}
              onSelectPlanet={planet => { window.location.hash = planetHref(planet); }} />
          </div>
        )}
        {route.page === 'catalog' && <Catalog />}
        {(route.page === 'details' || route.page === 'star') && (
          <div className="content dossier">
            <nav className="breadcrumbs" aria-label="현재 위치">
              <a href="#">오리온 항성계</a>
              {route.page === 'details' && (
                <><span aria-hidden="true">/</span><a href={planetHref(route.planet)}>{route.planet.name} 관측</a></>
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
                  <img className="dossier-planet" src={thumbnails[route.planet.id]} alt="" />
                </div>
                <PlanetDetails planet={route.planet} />
              </>
            ) : (
              <>
                <div className="dossier-header">
                  <div>
                    <p className="eyebrow">중심 항성</p>
                    <h1 data-page-heading tabIndex={-1}>{star.name}</h1>
                    <p className="type-label">{star.type}</p>
                  </div>
                </div>
                <StarDetails />
              </>
            )}
          </div>
        )}
      </main>
    </>
  );
}
