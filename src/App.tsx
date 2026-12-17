import { SimulationTime, useSimulationClock } from './SimulationTime';
import { companionsOf } from './system-simulation';
import { ExplorerIcon } from './ExplorerIcon';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { GraphicsPanel, PerformanceOverlay } from './GraphicsPanel';
import { readGraphicsSettings, saveGraphicsSettings } from './graphics-settings';
import { PlanetViewport, type ViewportActions, type ViewportStatus } from './PlanetViewport';
import { FullscreenButton } from './FullscreenButton';
import { describeError, ErrorScreen } from './ErrorScreen';
import type { ObservationView } from './viewport-controls';
import { minorSystem } from './minor-bodies';
import { planetPhysicalMetrics, surfaceGravity, type Planet } from './planets';
import { distanceFromOrion, orionSystem, systems, type StarSystem } from './galaxy';
import { GalaxyMap, spectralColor, type GalaxyCameraStatus, type GalaxyMapControls } from './GalaxyMap';
import { PlanetPreview } from './PlanetPreview';
import { BlackHolePreview } from './BlackHolePreview';
import { centralHref, readRoute, systemHref, type Route } from './navigation';
import { gases, atmosphereOptics } from './atmosphere';
import { condensateClouds } from './cloud-climate';
import { luminosityOf, orbitalPeriodHours } from './stellar-system';
import { planetHostMass } from './system-simulation';
import type { SpaceDestination, SpaceRenderer } from './space-renderer';
import type { StartupProgress } from './startup-assets';
import { StartupScreen } from './StartupScreen';
import { ExplorerHud, type TargetEntry, type TargetPanel } from './ExplorerHud';
import { MapGestureHelp } from './MapGestureHelp';
import { criticalImpact, diskInclinations, diskInnerRadius, eventHorizonKm } from './black-hole';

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

function planetSummary(system: StarSystem, planet: Planet) {
  const { moons, ring } = companionsOf(system, planet);
  return [planet.type, ring && '고리', moons.length && '위성 ' + moons.length].filter(Boolean).join(' · ');
}

function PlanetDetails({ planet, system }: { planet: Planet; system: StarSystem }) {
  const luminosity = planet.orbitCenter === 'primary' && system.star ? luminosityOf(system.star) : system.luminosity;
  const { gravityEarth, density, equilibriumTemperatureK } = planetPhysicalMetrics(planet, luminosity);
  const { atmosphere, orbit, spin } = planet;
  const { moons, ring } = companionsOf(system, planet);
  const isGasGiant = planet.appearance.terrain === 'gas';
  const clouds = condensateClouds(atmosphere, planet.temperatureC,
    atmosphereOptics(atmosphere, surfaceGravity(planet), planet.temperatureC, planet.radiusKm), {
      radiusKm: planet.radiusKm, gravity: surfaceGravity(planet), rotationHours: spin.periodHours, envelopeFraction: planet.bulk?.envelopeFraction, physical: planet.appearance.physical,
    })
    .sort((a, b) => a.altitude - b.altitude);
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
      {planet.bulk && <section className="detail-panel">
        <h2>내부 조성 및 표면 환경</h2>
        <Metrics entries={[
          ['고체핵 철 분율', `${number.format(100 * planet.bulk.ironFraction)}%`],
          ['고체핵 얼음 분율', `${number.format(100 * planet.bulk.iceFraction)}%`],
          ['기체 외피 질량 분율', `${number.format(100 * planet.bulk.envelopeFraction)}%`],
          ['지질 활동 지표', number.format(planet.bulk.activity)],
          ['휘발성 물질 상대 저장량 · 물', number.format(planet.bulk.volatileInventory.water)],
          ['휘발성 물질 상대 저장량 · 메탄', number.format(planet.bulk.volatileInventory.methane)],
          ['휘발성 물질 상대 저장량 · 암모니아', number.format(planet.bulk.volatileInventory.ammonia)],
          ['휘발성 물질 상대 저장량 · 이산화탄소', number.format(planet.bulk.volatileInventory.carbonDioxide)],
        ]} />
      </section>}
      {planet.surfaceSurvey && <section className="detail-panel">
        <h2>지표 관측 면적</h2>
        <Metrics entries={[
          ['액체 표면', `${number.format(100 * planet.surfaceSurvey.liquidFraction)}%`],
          ['얼음 및 서리', `${number.format(100 * planet.surfaceSurvey.frostFraction)}%`],
          ['노출된 고체 지표', `${number.format(100 * (planet.surfaceSurvey.bareFraction - planet.surfaceSurvey.meltFraction))}%`],
          ['용융 암석', `${number.format(100 * planet.surfaceSurvey.meltFraction)}%`],
        ]} />
        <p className="cloud-layer-reference">등면적 표본 {planet.surfaceSurvey.samples}개에서 추정한 면적입니다.</p>
      </section>}
      {planet.climateEnergy && <section className="detail-panel">
        <h2>복사 에너지 수지</h2>
        <Metrics entries={[
          ['흡수된 항성 복사', `${number.format(planet.climateEnergy.absorbedStellarWm2)} W/m²`],
          ['내부 열 플럭스', `${number.format(planet.climateEnergy.internalWm2)} W/m²`],
          ['우주로 방출되는 복사', `${number.format(planet.climateEnergy.outgoingWm2)} W/m²`],
          ['에너지 수지 오차', `${(100 * planet.climateEnergy.relativeResidual).toFixed(3)}%`],
          ['평형 수렴', planet.climateEnergy.converged ? '수렴' : '근사 해'],
        ]} />
      </section>}
      {planet.volatileBudget && <section className="detail-panel">
        <h2>휘발성 물질 질량 수지</h2>
        <Metrics entries={([
          ['water', '물'], ['methane', '메탄'], ['ammonia', '암모니아'], ['carbonDioxide', '이산화탄소'],
        ] as const).flatMap(([species, label]): [string, string][] => {
          const budget = planet.volatileBudget!;
          return [
            [`${label} · 대기`, `${number.format(budget.vapor[species])} kg/m²`],
            [`${label} · 응결 저장량`, `${number.format(budget.condensed[species])} kg/m²`],
          ];
        })} />
        <p className="cloud-layer-reference">단위 면적당 접근 가능한 저장량의 모델 추정치입니다.</p>
      </section>}
      <section className="detail-panel">
        <h2>자전과 공전</h2>
        <Metrics entries={[
          ['자전 주기', `${number.format(spin.periodHours)}시간 · ${rotationSense}`],
          ['자전축 기울기', `${spin.tiltDegrees}°`],
          ...(system.binary ? [['공전 중심', planet.orbitCenter === 'primary' ? system.star.name : '두 별의 공통 질량중심'] as [string, string]] : []),
          ['공전 주기', `${number.format(Math.round(orbitalPeriodHours(orbit, planetHostMass(system, planet)) / 24))}일`],
          ['궤도 긴반지름', `${orbit.semiMajorAxisAu} AU`],
          ['궤도 이심률', String(orbit.eccentricity)],
          ['궤도 경사', `${orbit.inclinationDegrees}°`],
          ['승교점 경도', `${orbit.ascendingNodeDegrees}°`],
          ['근일점 편각', `${orbit.periapsisDegrees}°`],
        ]} />
      </section>
      {(moons.length > 0 || ring) && <section className="detail-panel">
        <h2>위성과 고리</h2>
        {ring && <Metrics entries={[
          ['고리 안쪽 반지름', number.format(Math.round(ring.inner * planet.radiusKm)) + ' km'],
          ['고리 바깥 반지름', number.format(Math.round(ring.outer * planet.radiusKm)) + ' km'],
        ]} />}
        {moons.map(moon => <div className="moon-info" key={moon.id}>
          <a className="details-link" href={systemHref(system, 'moon/' + moon.id)}>{moon.name} 관측</a>
          <Metrics entries={[
            ['표면', moon.type.replace('자연 위성 · ', '')],
            ['평균 온도', moon.temperatureC.toFixed(1) + ' °C'],
            ['표면 중력', surfaceGravity(moon).toFixed(2) + ' m/s²'],
            ['위성 반지름', number.format(moon.radiusKm) + ' km'],
            ['궤도 반지름', number.format(Math.round(moon.distanceKm)) + ' km'],
            ['공전 주기', moon.periodHours.toFixed(1) + '시간'],
          ]} />
        </div>)}
      </section>}
      <section className="detail-panel">
        <h2>대기 조성</h2>
        <Metrics entries={[
          [isGasGiant ? '구름층 기준 압력' : '지표 기압', `${atmosphere.pressureBar < .001 ? atmosphere.pressureBar.toExponential(2) : number.format(atmosphere.pressureBar)} bar`],
          ...atmosphere.composition.map(({ gas, percent }): [string, string] => {
            const { name, formula } = gases[gas];
            return [`${name} · ${formula}`, `${number.format(percent)}%`];
          }),
        ]} />
      </section>
      <section className="detail-panel">
        <h2>구름층</h2>
        {clouds.length > 0 ? <>
          <p className="cloud-layer-reference">{isGasGiant ? '기준 구름층 위 고도' : '지표 기준 고도'}</p>
          <dl className="metrics cloud-layers">
            {clouds.map(({ condensate, phase, color, altitude }) => {
              const { name, formula } = condensate === 'water' ? { name: '물', formula: 'H₂O' } : gases[condensate];
              const state = phase === 'ice' ? '얼음' : phase === 'mixed' ? '방울·얼음' : '방울';
              const height = number.format(Math.round(altitude * planet.radiusKm));
              return (
                <div key={condensate}>
                  <dt>
                    <span className="cloud-layer-color" aria-hidden="true" style={{ backgroundColor: `color(srgb-linear ${color.join(' ')})` }} />
                    {name} · {formula}
                  </dt>
                  <dd>{state}<span>{height} km</span></dd>
                </div>
              );
            })}
          </dl>
        </> : <p className="cloud-layer-reference">{isGasGiant ? '기준 구름층만 있음' : '형성된 구름 없음'}</p>}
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

function CentralDetails({ system, bodyId }: { system: StarSystem; bodyId?: string }) {
  const { blackHole, binary } = system;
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
  const star = binary && bodyId === binary.companion.id ? binary.companion : system.star;
  return (
    <section className="detail-panel">
      <h2>항성 특성</h2>
      <Metrics entries={[
        ['항성 유형', star.type],
        ['나이', `${number.format(star.ageGyr * 10)}억 년`],
        ['질량', `태양의 ${star.massSolar}배`],
        ['반지름', `태양의 ${star.radiusSolar}배`],
        ['광도', `태양의 ${luminosityOf(star).toFixed(2)}배`],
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
  if (route.page === 'observe-central') return { system: route.system, view: { kind: 'central', bodyId: route.bodyId } };
  return null;
}

const systemEntries: TargetEntry[] = systems.map(system => ({
  id: system.id, name: system.name, description: system.architecture, code: system.code, icon: <SystemIcon system={system} />,
  keywords: system.blackHole ? `${system.blackHole.type} ${system.blackHole.catalogName}`
    : [system.star.type, system.binary?.companion.type, system.binary?.companion.name].filter(Boolean).join(' '),
}));

const diskPresets = [
  { label: '정면', inclination: diskInclinations.faceOn },
  { label: '사선', inclination: diskInclinations.oblique },
  { label: '측면', inclination: diskInclinations.edgeOn },
];

function SystemIcon({ system }: { system: StarSystem }) {
  return <span className={`system-star${system.blackHole ? ' black-hole-icon' : ''}`}
    style={{ '--star-color': spectralColor(system) } as CSSProperties} aria-hidden="true" />;
}

function systemTargets(system: StarSystem) {
  const central = system.blackHole ?? system.star;
  const companion = system.binary?.companion;
  const stars: TargetEntry[] = [
    { id: central.id, name: central.name, description: central.type, href: centralHref(system, true), icon: <SystemIcon system={system} /> },
    ...(companion ? [{ id: companion.id, name: companion.name, description: companion.type,
      href: centralHref(system, true, companion.id), icon: <SystemIcon system={system} /> }] : []),
  ];
  const planets = system.planets.map(planet => ({
    id: planet.id, name: planet.name, description: planetSummary(system, planet), code: planet.code,
    href: systemHref(system, `planet/${planet.id}`), icon: <PlanetPreview planet={planet} />,
  }));
  const moons = system.planets.flatMap(parent => companionsOf(system, parent).moons.map(moon => ({
    id: moon.id, name: moon.name, description: moon.type, code: moon.code,
    href: systemHref(system, 'moon/' + moon.id), icon: <PlanetPreview planet={moon} />,
  })));
  const minors = minorSystem(system)?.bodies.map(body => ({
    id: body.id, name: body.name, code: body.code, description: body.type + ' · 지름 ' + body.radiusKm * 2 + ' km',
    keywords: body.kind, icon: <ExplorerIcon name={body.kind} />,
    href: systemHref(system, 'minor/' + body.id),
  })) ?? [];
  const belt = minorSystem(system)?.belts.length ? [{
    id: 'belt', name: '소행성대', description: '궤도 지도', keywords: '소행성 지대 asteroid belt',
    icon: <ExplorerIcon name="orbit" />, href: systemHref(system, 'orbits'),
  }] : [];
  return { planets, all: [...stars, ...planets, ...belt, ...minors, ...moons] };
}

function targetPanel(route: Route, system: StarSystem, selectedBodyId?: string): TargetPanel {
  const bodyId = selectedBodyId ?? ('bodyId' in route ? route.bodyId : undefined);
  const central = system.binary && bodyId === system.binary.companion.id ? system.binary.companion : system.blackHole ?? system.star;
  const directory = { href: systemHref(system), label: '행성 목록', icon: 'list' } as const;
  const galaxy = { href: '#galaxy', label: '은하 지도', icon: 'orbit' } as const;
  const map = { href: systemHref(system, 'orbits'), label: '궤도 지도', icon: 'orbit' } as const;
  const centralDetails = { href: centralHref(system, false, bodyId), label: system.blackHole ? '블랙홀 정보' : '항성 정보' };
  const minor = selectedBodyId ? minorSystem(system)?.bodies.find(body => body.id === selectedBodyId)
    : route.page === 'observe' && 'kind' in route.planet ? route.planet : undefined;
  if (minor) return {
    name: minor.name, code: minor.code,
    metadata: [minor.type, '지름 ' + minor.radiusKm * 2 + ' km', '자전 ' + minor.periodHours.toFixed(1) + '시간'].join(' · '),
    primary: selectedBodyId ? { href: systemHref(system, 'minor/' + minor.id), label: minor.type + ' 관측' } : map,
    secondary: directory,
  };
  const planet = selectedBodyId ? system.planets.find(planet => planet.id === selectedBodyId)
    : route.page === 'observe' && !('kind' in route.planet) ? route.planet : undefined;
  const moon = selectedBodyId
    ? system.planets.flatMap(parent => companionsOf(system, parent).moons).find(body => body.id === selectedBodyId)
    : planet && 'parent' in planet ? planet : undefined;
  if (moon) return {
    name: moon.name, code: moon.code, metadata: moon.type,
    primary: selectedBodyId ? { href: systemHref(system, 'moon/' + moon.id), label: '위성 관측' }
      : { href: systemHref(system, 'planet/' + moon.parent.id), label: '모행성 관측' },
    secondary: { href: systemHref(system, 'planet/' + moon.parent.id + '/details'), label: '위성 정보' },
  };
  if (planet && !('parent' in planet)) {
    return {
      name: planet.name, code: planet.code, metadata: planetSummary(system, planet),
      primary: selectedBodyId ? { href: systemHref(system, `planet/${planet.id}`), label: '행성 관측' } : map,
      secondary: { href: systemHref(system, `planet/${planet.id}/details`), label: '행성 정보' },
    };
  }
  if (selectedBodyId || route.page === 'observe-central') {
    return {
      name: central.name, code: system.code, metadata: central.type,
      primary: selectedBodyId ? { href: centralHref(system, true, bodyId), label: system.blackHole ? '블랙홀 관측' : '항성 관측' }
        : system.blackHole ? galaxy : map,
      secondary: centralDetails,
    };
  }
  const distance = distanceFromOrion(system);
  return {
    name: system.name, code: system.code,
    metadata: [
      system.binary ? '쌍성계' : central.type,
      system.blackHole ? null : [`행성 ${system.planets.length}개`,
        minorSystem(system)?.belts.length ? `소행성대 ${minorSystem(system)!.belts.length}개` : null,
        minorSystem(system)?.bodies.some(body => body.kind === 'comet') ? '혜성' : null,
      ].filter(Boolean).join(' · '),
      distance > 0 ? `오리온에서 ${number.format(Math.round(distance))} 광년` : null,
    ].filter(Boolean).join(' · '),
    primary: route.page === 'galaxy'
      ? system.blackHole ? { href: centralHref(system, true), label: '블랙홀 관측' } : { ...map, label: '궤도 지도 열기' }
      : galaxy,
    secondary: system.blackHole ? centralDetails : directory,
  };
}

function Catalog({ system }: { system: StarSystem }) {
  const { star, planets } = system;
  if (!star) return null;
  return (
    <div className="content catalog">
      <div className="catalog-header">
        <div>
          <p className="planet-code">{system.code}</p>
          <h1 data-page-heading tabIndex={-1}>{system.name} 항성계</h1>
          <p className="catalog-intro">{system.architecture} · 행성 {planets.length}개</p>
        </div>
        <a className="details-link primary-action" href={systemHref(system, 'orbits')}><ExplorerIcon name="orbit" />궤도 지도 열기</a>
      </div>
      <section aria-labelledby="catalog-title">
        <div className="section-heading">
          <h2 id="catalog-title">행성 목록</h2>
        </div>
        <ul className="planet-list">
          {planets.map(entry => (
            <li key={entry.id}>
              <a className="planet-card" href={systemHref(system, `planet/${entry.id}`)}>
                <div className="card-visual">
                  <PlanetPreview planet={entry} />
                </div>
                <div className="card-label">
                  <span className="planet-code">{entry.code}</span>
                  <strong>{entry.name}</strong>
                  <small>{entry.type}</small>
                </div>
                <span className="catalog-measure"><span>반지름 </span>{number.format(entry.radiusKm)} km</span>
                <span className="catalog-measure"><span>평균 기온 </span>{number.format(entry.temperatureC)} °C</span>
                <span className="catalog-measure"><span>궤도 긴반지름 </span>{entry.orbit.semiMajorAxisAu} AU</span>
              </a>
            </li>
          ))}
        </ul>
      </section>
      <a className="star-link" href={systemHref(system, 'star/observe')}>
        <SystemIcon system={system} />
        <span><strong>{star.name}</strong><small>중심 항성 · {star.type}</small></span>
        <span className="star-link-action">항성 관측</span>
      </a>
    </div>
  );
}

export function App() {
  const clock = useSimulationClock();
  const [requestedRoute, setRequestedRoute] = useState(readRoute);
  const [displayedRoute, setDisplayedRoute] = useState(requestedRoute);
  const [selectedSystem, setSelectedSystem] = useState(requestedRoute.page === 'galaxy' ? orionSystem : requestedRoute.system);
  const [markerSelection, setMarkerSelection] = useState<{ route: Route; id: string }>();
  const [observation, setObservation] = useState(() => requestedView(requestedRoute));
  const canvas = useRef<HTMLCanvasElement>(null);
  const [renderer, setRenderer] = useState<SpaceRenderer>();
  const [startup, setStartup] = useState<StartupProgress>({ label: '렌더링 엔진 초기화' });
  const [bootComplete, setBootComplete] = useState(false);
  const [startupDismissed, setStartupDismissed] = useState(false);
  const [graphicsSettings, setGraphicsSettings] = useState(readGraphicsSettings);
  const [presentedScene, setPresentedScene] = useState<SpaceDestination>(null);
  const [gpuIssue, setGpuIssue] = useState<{ kind: 'creation-failed' | 'recovering' | 'failed'; detail: string }>();
  const [rendererAttempt, setRendererAttempt] = useState(0);
  const recovering = gpuIssue?.kind === 'recovering';
  const unavailable = Boolean(gpuIssue) && !recovering;
  const [travelling, setTravelling] = useState(false);
  const main = useRef<HTMLElement>(null);
  const galaxyControls = useRef<GalaxyMapControls>(null);
  const observationControls = useRef<ViewportActions>(null);
  const [galaxyCamera, setGalaxyCamera] = useState<GalaxyCameraStatus>({ enabled: true, atMin: false, atMax: false });
  const [localCamera, setLocalCamera] = useState<ViewportStatus>({
    enabled: false, atMin: false, atMax: false, flying: false,
  });
  const focusPage = useRef(false);
  const nextObservation = requestedView(requestedRoute);
  const openingGalaxy = requestedRoute.page === 'galaxy';
  const waitingForObservation = Boolean(nextObservation && presentedScene !== nextObservation.system
    && !gpuIssue && !requestedView(displayedRoute));
  const waitingForGalaxy = openingGalaxy && presentedScene !== null && presentedScene !== 'galaxy'
    && Boolean(requestedView(displayedRoute));
  const route = waitingForObservation || waitingForGalaxy ? displayedRoute : requestedRoute;
  const inGalaxy = route.page === 'galaxy';
  const system = inGalaxy ? selectedSystem : route.system;
  const viewing = Boolean(requestedView(route));
  const available = presentedScene !== null;
  const destination = openingGalaxy ? 'galaxy' : nextObservation?.system ?? null;
  const centralId = 'bodyId' in route ? route.bodyId : undefined;
  const central = system.binary && centralId === system.binary.companion.id ? system.binary.companion : system.blackHole ?? system.star;
  const scrollPanel = useRef<HTMLDivElement>(null);
  const localEntries = useMemo(() => systemTargets(system), [system]);
  const activeSelection = markerSelection?.route === route ? markerSelection : undefined;
  const selectedBodyId = inGalaxy ? undefined : activeSelection?.id;
  const selectedTarget = inGalaxy ? selectedSystem.id
    : selectedBodyId ?? (route.page === 'observe' ? route.planet.id : route.page === 'observe-central' ? central.id : undefined);
  const selectGalaxyMarker = useCallback((target: StarSystem) => {
    setSelectedSystem(target);
    setMarkerSelection({ route, id: target.id });
  }, [route]);
  const title = inGalaxy ? '은하 지도' : route.page === 'map' ? '궤도 지도'
    : route.page === 'observe' ? ('kind' in route.planet ? route.planet.type + ' 관측' : 'parent' in route.planet ? '위성 관측' : '행성 관측') : system.blackHole ? '블랙홀 관측' : '항성 관측';
  const startupVisible = !gpuIssue && !startupDismissed;
  const startupExiting = startupVisible && bootComplete && startup.ready === true && (!destination || available);
  const busy = startupVisible || travelling || (inGalaxy && waitingForObservation);
  const loadingMessage = inGalaxy ? '은하 지도 불러오는 중' : '3D 관측을 준비하는 중';
  const viewportStatus = travelling || (viewing && localCamera.flying) ? '비행 중'
    : (inGalaxy || viewing) && !available ? loadingMessage : '';
  const handleRendererError = useCallback((error: unknown) => {
    console.warn('Space renderer failed', error);
    setPresentedScene(null);
    setGpuIssue({ kind: 'failed', detail: describeError(error) });
  }, []);

  useEffect(() => {
    const target = canvas.current!;
    const listeners = new AbortController();
    let renderer: SpaceRenderer | undefined;
    const { signal } = listeners;
    void import('./space-renderer').then(({ createSpaceRenderer, WebGLUnavailableError }) => {
      if (signal.aborted) return;
      try {
        const initialRoute = readRoute();
        renderer = createSpaceRenderer(target, {
          onStartup: setStartup,
          onFlight: setTravelling,
          onGalaxyFlight: frame => galaxyControls.current?.showFlightFrame(frame),
          onFrame: setPresentedScene,
          onContextLost: ({ status, destination, buffer, textures, geometries, compatibilityMode }) => {
            setPresentedScene(null);
            setGpuIssue({ kind: 'recovering', detail: [
              'webglcontextlost',
              `브라우저 메시지 — ${status || '제공되지 않음'}`,
              `렌더링 대상 — ${destination === 'galaxy' ? '은하 지도' : destination ?? '미지정'}`,
              `렌더링 해상도 — ${buffer.join(' × ')} px`,
              `텍스처 ${textures}개 · 지오메트리 ${geometries}개`,
              `그래픽 설정 — ${compatibilityMode ? '호환 모드' : '기본 모드'}`,
            ].join('\n') });
          },
          onContextRestored: () => setGpuIssue(current => current?.kind === 'recovering' ? undefined : current),
          onError: handleRendererError,
        }, initialRoute.page === 'observe' && !('kind' in initialRoute.planet) ? initialRoute.planet : undefined);
        setRenderer(renderer);
      } catch (error) {
        if (!(error instanceof WebGLUnavailableError)) throw error;
        setGpuIssue({ kind: 'creation-failed', detail: [
          'WebGL 2 초기화 실패',
          `브라우저 메시지 — ${error.status || '제공되지 않음'}`,
        ].join('\n') });
      }
    }).catch(error => {
      if (!signal.aborted) handleRendererError(error);
    });

    return () => {
      listeners.abort();
      renderer?.dispose();
    };
  }, [handleRendererError, rendererAttempt]);

  useEffect(() => {
    if (!gpuIssue && startup.ready && (!destination || available)) setBootComplete(true);
  }, [gpuIssue, startup.ready, destination, available]);

  const dismissStartup = useCallback(() => setStartupDismissed(true), []);
  useEffect(() => {
    if (!startupExiting) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      dismissStartup();
      return;
    }
    // Safety net if the browser suppresses the animationend event.
    const timeout = window.setTimeout(dismissStartup, 850);
    return () => window.clearTimeout(timeout);
  }, [startupExiting, dismissStartup]);

  useEffect(() => {
    renderer?.setGraphicsSettings(graphicsSettings);
    saveGraphicsSettings(graphicsSettings);
  }, [renderer, graphicsSettings]);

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
          if (destination.view.kind === 'central' && previous.view.kind === 'central' && destination.view.bodyId !== previous.view.bodyId) {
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
    if (unavailable) return;
    const sectionSelector = inGalaxy || viewing ? '.explorer' : '.app-scroll';
    const heading = main.current?.querySelector<HTMLElement>(`${sectionSelector} [data-page-heading]`);
    if (heading) {
      const section = route.page === 'details' ? ' 행성 정보'
        : route.page === 'central' ? ` ${route.system.blackHole ? '블랙홀 정보' : '항성 정보'}`
        : '';
      const name = route.page === 'observe' ? route.planet.name + ' 관측'
        : route.page === 'observe-central' ? central.name + ' 관측' : heading.textContent;
      document.title = `${name}${section} · SurV`;
    }
    if (!focusPage.current) return;
    focusPage.current = false;
    if (scrollPanel.current) scrollPanel.current.scrollTop = 0;
    heading?.focus({ preventScroll: true });
  }, [route, inGalaxy, unavailable, viewing]);

  return (
    <>
      {startupVisible && <StartupScreen progress={startup} exiting={startupExiting} onExited={dismissStartup} />}
      <header className="topbar" hidden={unavailable} inert={recovering || startupVisible}>
        <a className="brand" href="#galaxy" aria-label="SurV"><ExplorerIcon name="orbit" /><strong>SurV</strong></a>
        <nav className="flight-path" aria-label="탐색 경로">
          <a href="#galaxy" aria-current={inGalaxy ? 'page' : undefined}>은하 지도</a>
          {!inGalaxy && (
            <span className="flight-path-detail">
              <span aria-hidden="true">/</span>
              <a className="path-system" href={system.blackHole ? centralHref(system) : systemHref(system, 'orbits')}
                aria-current={route.page === 'map' || (system.blackHole && route.page === 'central') ? 'page' : undefined}>
                {system.name}
              </a>
              {route.page !== 'map' && !(system.blackHole && route.page === 'central') && (
                <>
                  <span aria-hidden="true">/</span>
                  <a className="path-body" href={route.page === 'observe' || route.page === 'details' ? systemHref(system, ('kind' in route.planet ? 'minor/' : 'parent' in route.planet ? 'moon/' : 'planet/') + route.planet.id)
                    : route.page === 'observe-central' ? centralHref(system, true, centralId)
                    : route.page === 'central' ? centralHref(system, false, centralId) : systemHref(system)}
                    aria-current={route.page === 'details' ? undefined : 'page'}>
                    {route.page === 'observe' || route.page === 'details' ? route.planet.name
                      : route.page === 'observe-central' ? (system.blackHole ? '관측' : central.name)
                      : route.page === 'central' ? central.name : '행성 목록'}
                  </a>
                  {route.page === 'details' && <span className="path-detail" aria-current="page">정보</span>}
                </>
              )}
            </span>
          )}
        </nav>
        <div className="header-tools">
          <details className="sky-credit">
            <summary className="data-credit" aria-label="은하 모델과 관측 데이터 출처" title="은하 모델과 관측 데이터 출처">
              <span className="info-icon" aria-hidden="true">i</span><span className="data-credit-label">은하 정보</span>
            </summary>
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

      <main ref={main} className="app-main" hidden={unavailable} inert={recovering || startupVisible}>
        <div className="space-background" aria-hidden="true" hidden={!destination}>
          <canvas key={rendererAttempt} id="space-canvas" ref={canvas} data-ready={available} />
        </div>
        <ExplorerHud active={inGalaxy || viewing} pending={waitingForObservation && !inGalaxy} busy={busy} title={title}
          subtitle={inGalaxy ? `${systems.length}개 관측 대상` : system.name}
          scope={inGalaxy ? 'galaxy' : system.id} target={targetPanel(route, system, selectedBodyId)} markerSelection={activeSelection}
          planets={localEntries.planets}
          entries={inGalaxy ? systemEntries : localEntries.all} selectedId={selectedTarget}
          onSelect={id => {
            const selected = systems.find(entry => entry.id === id);
            if (selected) galaxyControls.current?.selectSystem(selected);
          }}
          map={<GalaxyMap ref={galaxyControls} viewportCanvas={canvas} active={inGalaxy || openingGalaxy} pending={waitingForGalaxy}
            selected={selectedSystem} onSelect={selectGalaxyMarker} onCameraStatus={setGalaxyCamera}
            renderer={renderer} travelling={travelling} />}
          camera={inGalaxy ? galaxyCamera : localCamera} scale={inGalaxy ? galaxyCamera.scale : undefined}
          onZoom={direction => (inGalaxy ? galaxyControls : observationControls).current?.zoom(direction)}
          onReset={() => (inGalaxy ? galaxyControls : observationControls).current?.reset()}
          settingsPanel={<GraphicsPanel settings={graphicsSettings} onChange={setGraphicsSettings} />}
          overlay={graphicsSettings.performanceOverlay && <PerformanceOverlay
            renderer={renderer} settings={graphicsSettings} scene={title}
            target={route.page === 'observe' ? route.planet.name : route.page === 'observe-central' ? central.name : system.name} />}
          help={inGalaxy || route.page === 'map' ? <MapGestureHelp /> : '드래그로 회전 · 스크롤 또는 두 손가락으로 확대'}
          timeControl={<SimulationTime clock={clock} />}
          extra={viewing && system.blackHole && (
            <div className="explorer-extra">
              <div className="disk-presets" role="group" aria-label="강착원반 관측 각도">
                {diskPresets.map(({ label, inclination }) => (
                  <button type="button" key={inclination} disabled={busy || !localCamera.enabled}
                    aria-pressed={localCamera.blackHolePose?.inclination === inclination}
                    onClick={() => observationControls.current?.setDiskInclination(inclination)}>{label}</button>
                ))}
              </div>
              {localCamera.blackHolePose && available && (
                <dl className="black-hole-readings">
                  <div><dt title="원반 정면에서 잰 각도">원반 경사각</dt><dd>{localCamera.blackHolePose.inclination}°</dd></div>
                  <div><dt>중심까지</dt><dd>{number.format(Math.round(localCamera.blackHolePose.distanceKm))} km</dd></div>
                </dl>
              )}
            </div>
          )}>
          <div className="flight-status" role="status">{viewportStatus}</div>
          {observation && (
            <div className="observation" id="planet-view" hidden={!nextObservation && !viewing}
              data-pending={waitingForObservation} inert={waitingForObservation || travelling}>
              <PlanetViewport clock={clock} ref={observationControls} key={observation.system.id} system={observation.system} view={observation.view}
                canvas={canvas} active={Boolean(nextObservation)} onCameraStatus={setLocalCamera}
                renderer={renderer} frameReady={presentedScene === observation.system}
                travelling={travelling} onError={handleRendererError}
                selectedBodyId={selectedBodyId} onSelectBody={id => setMarkerSelection({ route, id })} />
            </div>
          )}
        </ExplorerHud>
        {!inGalaxy && !viewing && (
          <div className="app-scroll" ref={scrollPanel}>
            {route.page === 'catalog' && <Catalog key={system.id} system={route.system} />}
            {(route.page === 'details' || route.page === 'central') && (
              <div className="content dossier" key={route.page === 'details' ? `${system.id}/planet/${route.planet.id}` : centralHref(system, false, centralId)}>
                {route.page === 'details' ? (
                  <>
                    <div className="dossier-header">
                      <div>
                        <p className="planet-code">{route.planet.code}</p>
                        <h1 data-page-heading tabIndex={-1}>{route.planet.name}</h1>
                        <p className="type-label">{route.planet.type}</p>
                        <p className="summary">{route.planet.description}</p>
                        <div className="dossier-actions">
                          <a className="details-link primary-action" href={systemHref(system, `planet/${route.planet.id}`)}><ExplorerIcon name="camera" />행성 관측</a>
                          <a className="details-link" href={systemHref(system)}><ExplorerIcon name="list" />행성 목록</a>
                        </div>
                      </div>
                      <PlanetPreview className="dossier-planet" planet={route.planet} />
                    </div>
                    <PlanetDetails planet={route.planet} system={system} />
                  </>
                ) : (
                  <>
                    <div className={`dossier-header${system.blackHole ? ' black-hole-dossier' : ''}`}>
                      <div>
                        <p className={system.blackHole ? 'planet-code' : 'eyebrow'}>{system.blackHole ? system.code : system.binary ? '쌍성계' : '중심 항성'}</p>
                        <h1 data-page-heading tabIndex={-1}>{central.name}</h1>
                        <p className="type-label">{central.type}</p>
                        {system.blackHole && (
                          <>
                            <p className="summary">태양 질량의 {number.format(system.blackHole.massSolar)}배인 가상의 블랙홀입니다. 관측 화면은 비회전 블랙홀과 얇은 강착원반을 모델링합니다.</p>
                          </>
                        )}
                        <div className="dossier-actions">
                          <a className="details-link primary-action" href={centralHref(system, true, centralId)}>
                            <ExplorerIcon name="camera" />{system.blackHole ? '블랙홀 관측' : '항성 관측'}
                          </a>
                        </div>
                      </div>
                      {system.blackHole ? <BlackHolePreview className="black-hole-cover" alt="휘어진 별빛과 강착원반 사이에 보이는 블랙홀 그림자" />
                        : <SystemIcon system={system} />}
                    </div>
                    <CentralDetails system={system} bodyId={centralId} />
                  </>
                )}
              </div>
            )}
          </div>
        )}
      </main>
      {gpuIssue && (
        <ErrorScreen
          title={gpuIssue.kind === 'creation-failed' ? '그래픽 연결을 시작하지 못했습니다'
            : recovering ? '그래픽 연결이 끊겼습니다' : '관측 화면을 그리지 못했습니다'}
          message={gpuIssue.kind === 'creation-failed'
            ? '브라우저에서 WebGL 2 연결을 만들지 못했습니다. 다시 시도해도 계속 실패하면 브라우저를 완전히 종료한 뒤 다시 열어 주세요.'
            : recovering ? '연결이 복구되면 관측을 이어갑니다.'
              : '다시 시도하면 현재 페이지에서 그래픽 연결을 새로 시작합니다.'}
          detail={gpuIssue.detail} recovering={recovering} onRetry={() => {
            // A lost context cannot be replaced by calling getContext on the same canvas.
            if (recovering) { window.location.reload(); return; }
            setPresentedScene(null);
            setRenderer(undefined);
            setStartup({ label: '렌더링 엔진 초기화' });
            setBootComplete(false);
            setStartupDismissed(false);
            setGpuIssue(undefined);
            setRendererAttempt(attempt => attempt + 1);
          }} />
      )}
    </>
  );
}
