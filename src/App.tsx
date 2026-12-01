import { useRef, useState } from 'react';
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
    <div>
      <div className="type-tag">{planet.type}</div>
      <p className="summary">{planet.description}</p>
      <Metrics entries={[
        [isGasGiant ? '구름층 반지름' : '반지름', `${number.format(planet.radiusKm)} km`],
        ['질량', `지구의 ${number.format(planet.massEarth)}배`],
        ['평균 밀도', `${density.toFixed(2)} g/cm³`],
        [isGasGiant ? '구름층 중력' : '표면 중력', `${gravityEarth.toFixed(2)} g`],
        ['평균 기온', `${number.format(planet.temperatureC)} °C`],
        ['복사 평형 온도', `${Math.round(equilibriumTemperatureK)} K`],
        ['본드 반사율', `${number.format(100 * planet.bondAlbedo)}%`],
      ]} />
      <h3>자전과 공전</h3>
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
      <h3>대기 조성</h3>
      <Metrics entries={[
        [isGasGiant ? '구름층 기준 압력' : '지표 기압', `${atmosphere.pressureBar} bar`],
        ...atmosphere.composition.map(({ gas, percent }): [string, string] => {
          const { name, formula } = gases[gas];
          return [`${name} · ${formula}`, `${number.format(percent)}%`];
        }),
      ]} />
      <h3>확인된 자원</h3>
      <ul className="resources">
        {planet.resources.map(resource => <li key={resource}>{resource}</li>)}
      </ul>
      <h3>중심 항성 · {star.name}</h3>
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
    </div>
  );
}

export function App() {
  const [selection, setSelection] = useState({ planet: planets[0] });
  const [observedPlanet, setObservedPlanet] = useState(planets[0]);
  const dialog = useRef<HTMLDialogElement>(null);
  const space = useRef<HTMLCanvasElement>(null);
  const { planet } = selection;
  const selectPlanet = (entry: Planet) => setSelection({ planet: entry });

  return (
    <>
      <div className="space-background" aria-hidden="true">
        <canvas ref={space} id="space-canvas" />
      </div>
      <header className="topbar">
        <div className="brand"><span className="brand-mark" aria-hidden="true" /><strong>성간 항로</strong></div>
        <div className="system"><span className="live-dot" aria-hidden="true" /> 오리온 항성계</div>
      </header>

      <main className="game">
        <PlanetViewport selection={selection} canvas={space} onSelectPlanet={selectPlanet} onObservePlanet={setObservedPlanet} />
        <section className="dock" aria-labelledby="catalog-title">
          <div className="dock-heading">
            <h2 id="catalog-title">행성 선택 <span>{planets.length}개</span></h2>
            <button type="button" className="scan-button" aria-haspopup="dialog" aria-controls="details-dialog"
              onClick={() => dialog.current?.showModal()}>
              <span className="scan-icon" aria-hidden="true" />행성 정보
            </button>
          </div>
          <div className="planet-list" role="group" aria-label="관측할 행성 선택">
            {planets.map(entry => (
              <button type="button" className="planet-card" key={entry.id} aria-pressed={entry.id === planet.id}
                onClick={() => selectPlanet(entry)}>
                <img src={thumbnails[entry.id]} alt="" width="86" height="86" />
                <span><strong>{entry.name}</strong><small>{entry.type}</small></span>
              </button>
            ))}
          </div>
        </section>
      </main>

      <dialog ref={dialog} className="readout" id="details-dialog" aria-labelledby="readout-title"
        onClick={event => {
          if (event.target !== event.currentTarget) return;
          const { left, top, right, bottom } = event.currentTarget.getBoundingClientRect();
          if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) {
            event.currentTarget.close();
          }
        }}>
        <div className="readout-heading">
          <h2 id="readout-title">{observedPlanet.name} · 행성 정보</h2>
          <form method="dialog">
            <button type="submit" className="icon-button" aria-label="행성 정보 닫기" autoFocus>×</button>
          </form>
        </div>
        <PlanetDetails planet={observedPlanet} />
      </dialog>
    </>
  );
}
