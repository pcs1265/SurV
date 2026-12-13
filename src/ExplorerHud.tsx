import { ExplorerIcon } from './ExplorerIcon';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CameraControls } from './CameraControls';
import { buildInfo, buildLabel, buildTime } from './build-info';
import { searchTargets } from './target-search';

export interface CameraStatus {
  enabled: boolean;
  atMin: boolean;
  atMax: boolean;
}

export interface TargetEntry {
  id: string;
  name: string;
  description: string;
  code?: string;
  keywords?: string;
  icon?: ReactNode;
  href?: string;
}

export interface TargetPanel {
  name: string;
  code: string;
  metadata: string;
  primary: { href: string; label: string; icon?: 'orbit' };
  secondary: { href: string; label: string; icon?: 'list' };
}

const menus = [
  { id: 'target', label: '대상' },
  { id: 'directory', label: '검색' },
  { id: 'camera', label: '시점' },
  { id: 'settings', label: '설정' },
] as const;

type ExplorerMenu = typeof menus[number]['id'];

export function ExplorerHud({ active, pending, busy, title, subtitle, scope, target, planets, entries, selectedId, markerSelection, onSelect,
  camera, onZoom, onReset, scale, help, timeControl, extra, settingsPanel, overlay, map, children }: {
  active: boolean;
  pending: boolean;
  busy: boolean;
  title: string;
  subtitle: string;
  scope: string;
  target: TargetPanel;
  planets: readonly TargetEntry[];
  entries: readonly TargetEntry[];
  selectedId?: string;
  markerSelection?: { id: string };
  onSelect: (id: string) => void;
  camera: CameraStatus;
  onZoom: (direction: -1 | 1) => void;
  onReset: () => void;
  scale?: { width: number; label: string };
  help: ReactNode;
  timeControl?: ReactNode;
  extra?: ReactNode;
  settingsPanel: ReactNode;
  overlay?: ReactNode;
  map: ReactNode;
  children: ReactNode;
}) {
  const [menu, setMenu] = useState<ExplorerMenu | 'graphics' | null>('target');
  const [immersive, setImmersive] = useState(false);
  const displayToggle = useRef<HTMLButtonElement>(null);
  const [query, setQuery] = useState('');
  const buttons = useRef<Partial<Record<ExplorerMenu, HTMLButtonElement | null>>>({});
  const input = useRef<HTMLInputElement>(null);
  const focusSearchOnOpen = useRef(false);
  const resultList = useRef<HTMLUListElement>(null);
  const targetHeading = useRef<HTMLHeadingElement>(null);
  const graphicsEntry = useRef<HTMLButtonElement>(null);
  const graphicsBack = useRef<HTMLButtonElement>(null);
  const open = (id: ExplorerMenu | 'graphics') => active && !immersive && menu === id;
  const graphicsOpen = open('graphics');
  const filtered = useMemo(() => searchTargets(entries, query), [entries, query]);
  const directoryOpen = open('directory');

  useEffect(() => {
    if (directoryOpen && !busy && (focusSearchOnOpen.current || window.matchMedia('(pointer: fine)').matches)) {
      input.current?.focus({ preventScroll: true });
    }
    focusSearchOnOpen.current = false;
  }, [busy, directoryOpen]);

  useEffect(() => {
    if (graphicsOpen) graphicsBack.current?.focus({ preventScroll: true });
  }, [graphicsOpen]);

  useEffect(() => {
    setQuery('');
    setMenu('target');
  }, [scope]);

  useEffect(() => {
    setMenu(current => current ?? 'target');
  }, [selectedId]);

  useEffect(() => {
    if (markerSelection) setMenu('target');
  }, [markerSelection]);

  useEffect(() => {
    if (!active) {
      setImmersive(false);
      return;
    }
    if (busy) return;
    function shortcut(event: KeyboardEvent) {
      const element = event.target;
      if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey
        || event.repeat || (element instanceof HTMLElement
          && (element.isContentEditable || element.closest('input, textarea, select')))) return;
      if (event.code === 'KeyH' || event.key.toLowerCase() === 'h' || (immersive && event.key === 'Escape')) {
        event.preventDefault();
        setImmersive(current => !current);
        displayToggle.current?.focus({ preventScroll: true });
        return;
      }
      if (event.key !== '/') return;
      event.preventDefault();
      setImmersive(false);
      if (menu === 'directory' && !immersive) input.current?.focus({ preventScroll: true });
      else {
        focusSearchOnOpen.current = true;
        setMenu('directory');
      }
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [active, busy, menu, immersive]);

  function closeMenu(id: ExplorerMenu) {
    setMenu(null);
    buttons.current[id]?.focus({ preventScroll: true });
  }

  function backToSettings() {
    setMenu('settings');
    requestAnimationFrame(() => graphicsEntry.current?.focus({ preventScroll: true }));
  }

  function focusResult(index: number) {
    const results = resultList.current?.querySelectorAll<HTMLElement>('a, button');
    if (!results?.length) return;
    results[Math.max(0, Math.min(index, results.length - 1))]?.focus();
  }

  useEffect(() => {
    if (busy || !active) setMenu(current => current === 'directory' ? 'target' : current);
  }, [active, busy]);

  function select(entry: TargetEntry) {
    setMenu('target');
    if (entry.href) {
      window.location.hash = entry.href;
    } else {
      onSelect(entry.id);
      requestAnimationFrame(() => targetHeading.current?.focus({ preventScroll: true }));
    }
  }

  return (
    <section className="viewer explorer" hidden={!active && !pending} data-immersive={immersive} data-pending={pending} inert={pending} aria-labelledby="explorer-title"
      onKeyDown={event => {
        if (immersive || event.key !== 'Escape' || !menu) return;
        event.preventDefault();
        if (menu === 'graphics') backToSettings();
        else closeMenu(menu);
      }}>
      <div className="scene-heading">
        <h1 key={title} id="explorer-title" data-page-heading tabIndex={-1}>{title}</h1>
        <p key={subtitle}>{subtitle}</p>
      </div>
      <button type="button" className="display-toggle" ref={displayToggle}
        aria-label={immersive ? '표시 복원' : '화면 정리'} aria-keyshortcuts="H"
        title={immersive ? '화면 표시 복원 (H)' : '화면 정리 (H)'}
        onClick={() => setImmersive(current => !current)}>
        <ExplorerIcon name="layers" />
        <span>{immersive ? '표시 복원' : '화면 정리'}</span>
        <kbd aria-hidden="true">H</kbd>
      </button>
      <div className="explorer-footer">
        <nav className="explorer-bar" aria-label="탐색 메뉴">
          {menus.map(({ id, label }) => (
            <button key={id} type="button" ref={element => { buttons.current[id] = element; }}
              disabled={id === 'directory' && busy} aria-controls={id === 'settings' && graphicsOpen ? 'explorer-graphics' : `explorer-${id}`}
              aria-expanded={open(id) || (id === 'settings' && graphicsOpen)}
              aria-keyshortcuts={id === 'directory' ? '/' : undefined}
              title={id === 'directory' ? '관측 대상 검색 (/)' : label}
              onClick={event => {
                if (directoryOpen) event.currentTarget.focus({ preventScroll: true });
                if (id === 'directory' && !directoryOpen) focusSearchOnOpen.current = event.detail === 0;
                setMenu(menu === id || (id === 'settings' && graphicsOpen) ? null : id);
              }}>
              <ExplorerIcon name={id} />
              <span>{label}</span>
              {id === 'directory' && <kbd aria-hidden="true">/</kbd>}
            </button>
          ))}
        </nav>
      </div>
      {active && overlay}
      <div className="explorer-quick-controls" hidden={!active || open('camera')} inert={!active || open('camera')}>
        {scale && <div className="galaxy-scale" aria-label={scale.label}>
          <span style={{ width: scale.width }} />{scale.label}
        </div>}
        {active && !open('camera') && timeControl}
        <CameraControls label="빠른 시점 조작" disabled={busy || !camera.enabled} atMin={camera.atMin} atMax={camera.atMax}
          onZoom={onZoom} onReset={onReset} />
      </div>
      <section className="explorer-menu-panel explorer-target hud-panel" id="explorer-target" aria-labelledby="explorer-target-title"
        hidden={!open('target')} inert={!open('target')}>
        <div className="explorer-target-heading" key={scope + ':' + target.code + ':' + target.name}>
          <div>
            <h2 id="explorer-target-title" ref={targetHeading} tabIndex={-1}>{target.name}</h2>
            <span className="planet-code">{target.code}</span>
            <p className="target-meta" title={target.metadata}>{target.metadata}</p>
          </div>
          <button className="hud-close" type="button" aria-label="대상 정보 닫기" onClick={() => closeMenu('target')}>×</button>
        </div>
        {open('target') && planets.length > 0 && (
          <nav className="planet-strip" aria-label="행성 바로 관측" inert={busy}>
            {planets.map(planet => (
              <a key={planet.id} href={planet.href} title={planet.name} aria-label={planet.name + ' 관측'}
                aria-current={planet.id === selectedId ? 'page' : undefined}>
                {planet.icon}<span>{planet.name}</span>
              </a>
            ))}
          </nav>
        )}
        <div className="explorer-actions" inert={busy}>
          <a className="explorer-primary" href={target.primary.href}>
            <ExplorerIcon name={target.primary.icon ?? 'camera'} />
            {target.primary.label}
          </a>
          <a className="details-link" href={target.secondary.href}>
            <ExplorerIcon name={target.secondary.icon ?? 'info'} />
            {target.secondary.label}
          </a>
        </div>
      </section>
      <section className="explorer-menu-panel explorer-tools hud-panel" id="explorer-camera" aria-label="시점 조작"
        hidden={!open('camera')} inert={!open('camera')}>
        <div className="hud-section-heading">
          <h2>시점 조작</h2>
          <button className="hud-close" type="button" aria-label="시점 조작 닫기" onClick={() => closeMenu('camera')}>×</button>
        </div>
        <div className="explorer-camera-row">
          {scale && <div className="galaxy-scale" aria-label={scale.label}>
            <span style={{ width: scale.width }} />{scale.label}
          </div>}
          {open('camera') && timeControl}
          <CameraControls label="시점 조작" disabled={busy || !camera.enabled} atMin={camera.atMin} atMax={camera.atMax}
            onZoom={onZoom} onReset={onReset} />
        </div>
        <p className="explorer-help" id="explorer-help">{help}</p>
        {extra}
      </section>
      <section className="explorer-menu-panel explorer-settings hud-panel" id="explorer-settings"
        aria-labelledby="explorer-menu-title" hidden={!open('settings')} inert={!open('settings')}>
        <div className="hud-section-heading">
          <h2 id="explorer-menu-title">설정</h2>
          <button className="hud-close" type="button" aria-label="설정 닫기" onClick={() => closeMenu('settings')}>×</button>
        </div>
        <button className="hud-submenu-entry" type="button" ref={graphicsEntry} aria-controls="explorer-graphics"
          onClick={() => setMenu('graphics')}>그래픽 설정</button>
        <details className="build-details" aria-label="실행 버전 정보">
          <summary>실행 버전</summary>
          <span>{buildLabel}</span>
          <code>{buildInfo.revision ?? 'Git 커밋 확인 불가'}</code>
          <span>{buildInfo.mode === 'dev' ? '개발 서버 시작' : '빌드 생성'}: {buildTime}</span>
          <span>{buildInfo.dirty === null ? '작업 트리 상태 확인 불가' : buildInfo.dirty ? '* 커밋되지 않은 변경 포함' : '커밋된 소스'}</span>
        </details>
      </section>
      <section className="explorer-menu-panel explorer-settings hud-panel" id="explorer-graphics"
        aria-labelledby="graphics-settings-title" hidden={!graphicsOpen} inert={!graphicsOpen}>
        <div className="hud-section-heading">
          <button className="hud-close hud-submenu-back" type="button" ref={graphicsBack}
            aria-controls="explorer-settings" aria-label="설정으로 돌아가기" title="설정으로 돌아가기"
            onClick={backToSettings} />
          <h2 id="graphics-settings-title">그래픽 설정</h2>
          <button className="hud-close" type="button" aria-label="그래픽 설정 닫기" onClick={() => closeMenu('settings')}>×</button>
        </div>
        {settingsPanel}
      </section>
      <section className="explorer-menu-panel explorer-directory hud-panel" id="explorer-directory" aria-label="관측 대상 목록"
        hidden={!directoryOpen} inert={!directoryOpen || busy}>
        <div className="hud-section-heading">
          <h2>관측 대상 검색</h2>
          <button className="hud-close" type="button" aria-label="검색 닫기" onClick={() => closeMenu('directory')}>×</button>
        </div>
        <div className="explorer-search-field">
          <span className="search-icon" aria-hidden="true" />
          <input ref={input} aria-label="관측 대상 검색" type="search" placeholder="이름, 코드, 유형 검색" value={query}
            onChange={event => setQuery(event.currentTarget.value)}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === 'ArrowDown' && filtered.length) {
                event.preventDefault();
                focusResult(0);
              } else if (event.key === 'Enter' && filtered.length === 1) {
                event.preventDefault();
                select(filtered[0]);
              }
            }} />
          {query && <button className="hud-close search-clear" type="button" aria-label="검색어 지우기"
            onClick={() => { setQuery(''); input.current?.focus({ preventScroll: true }); }}>×</button>}
        </div>
        {directoryOpen && <p className="explorer-result-count" role="status">
          {query.trim() ? '검색 결과' : '관측 대상'} {filtered.length.toLocaleString('ko-KR')}개
        </p>}
        {directoryOpen && <ul ref={resultList} className="explorer-results" onKeyDown={event => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
          const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('a, button'));
          const index = items.indexOf(document.activeElement as HTMLElement);
          if (index < 0) return;
          event.preventDefault();
          if (event.key === 'ArrowUp' && index === 0) input.current?.focus({ preventScroll: true });
          else focusResult(index + (event.key === 'ArrowDown' ? 1 : -1));
        }}>
          {filtered.map(entry => {
            const { id, name, description, code, icon, href } = entry;
            const label = (
              <>
                {icon}
                <span className="target-entry-label">{name}<span className="target-description">{description}</span></span>
                {code && <small>{code}</small>}
              </>
            );
            return <li key={id}>{href
              ? <a href={href} aria-current={id === selectedId ? 'page' : undefined}
                onClick={event => {
                  if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) setMenu('target');
                }}>{label}</a>
              : <button type="button" aria-pressed={id === selectedId} onClick={() => select(entry)}>{label}</button>}
            </li>;
          })}
        </ul>}
        {directoryOpen && filtered.length === 0 && <p className="explorer-empty">일치하는 대상이 없습니다. 이름이나 코드를 다시 확인하세요.</p>}
      </section>
      {map}
      <div className="stage explorer-stage">
        {children}
      </div>
    </section>
  );
}
