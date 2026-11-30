import { useRef, useState } from 'react';
import { PlanetViewport } from './PlanetViewport';
import { planets, type Planet } from './planets';
import { thumbnails } from './thumbnails';

function PlanetDetails({ planet }: { planet: Planet }) {
  const metrics = [
    ['표면 중력', planet.gravity], ['평균 기온', planet.temperature],
    ['대기 조성', planet.air], ['자전 주기', planet.day],
  ];
  return (
    <div>
      <div className="type-tag">{planet.type}</div>
      <p className="summary">{planet.description}</p>
      <dl className="metrics">
        {metrics.map(([label, value]) => (
          <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
        ))}
      </dl>
      <h3>확인된 자원</h3>
      <ul className="resources">
        {planet.resources.map(resource => <li key={resource}>{resource}</li>)}
      </ul>
    </div>
  );
}

export function App() {
  const [selection, setSelection] = useState({ planet: planets[0] });
  const [modalOpen, setModalOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const space = useRef<HTMLCanvasElement>(null);
  const { planet } = selection;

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
        <PlanetViewport selection={selection} modalOpen={modalOpen} canvas={space} />
        <section className="dock" aria-labelledby="catalog-title">
          <div className="dock-heading">
            <h2 id="catalog-title">행성 선택 <span>{planets.length}개</span></h2>
            <button type="button" className="scan-button" aria-haspopup="dialog" aria-controls="details-dialog"
              onClick={() => {
                dialog.current?.showModal();
                setModalOpen(true);
              }}>
              <span className="scan-icon" aria-hidden="true" />행성 정보
            </button>
          </div>
          <div className="planet-list" role="group" aria-label="관측할 행성 선택">
            {planets.map(entry => (
              <button type="button" className="planet-card" key={entry.id} aria-pressed={entry.id === planet.id}
                onClick={() => setSelection({ planet: entry })}>
                <img src={thumbnails[entry.id]} alt="" width="86" height="86" />
                <span><strong>{entry.name}</strong><small>{entry.type}</small></span>
              </button>
            ))}
          </div>
        </section>
      </main>

      <dialog ref={dialog} className="readout" id="details-dialog" aria-labelledby="readout-title"
        onClose={() => setModalOpen(false)}
        onClick={event => {
          if (event.target !== event.currentTarget) return;
          const { left, top, right, bottom } = event.currentTarget.getBoundingClientRect();
          if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) {
            event.currentTarget.close();
          }
        }}>
        <div className="readout-heading">
          <h2 id="readout-title">{planet.name} · 행성 정보</h2>
          <form method="dialog">
            <button type="submit" className="icon-button" aria-label="행성 정보 닫기" autoFocus>×</button>
          </form>
        </div>
        <PlanetDetails planet={planet} />
      </dialog>
    </>
  );
}
