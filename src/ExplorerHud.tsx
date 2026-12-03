import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CameraControls } from './CameraControls';
import { buildInfo, buildLabel, buildTime } from './build-info';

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
  icon: ReactNode;
  primary: { href: string; label: string };
  secondary: { href: string; label: string };
}

const menus = [
  { id: 'target', label: '대상', icon: 'target-icon' },
  { id: 'directory', label: '검색', icon: 'search-icon' },
  { id: 'camera', label: '시점', icon: 'reset-icon' },
  { id: 'settings', label: '메뉴', icon: 'menu-icon' },
] as const;

type ExplorerMenu = typeof menus[number]['id'];

export function ExplorerHud({ active, pending, busy, title, subtitle, scope, target, entries, selectedId, onSelect,
  camera, onZoom, onReset, scale, help, timeControl, extra, settingsPanel, overlay, children }: {
  active: boolean;
  pending: boolean;
  busy: boolean;
  title: string;
  subtitle: string;
  scope: string;
  target: TargetPanel;
  entries: readonly TargetEntry[];
  selectedId?: string;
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
  children: ReactNode;
}) {
  const [menu, setMenu] = useState<ExplorerMenu | null>('target');
  const [query, setQuery] = useState('');
  const buttons = useRef<Partial<Record<ExplorerMenu, HTMLButtonElement | null>>>({});
  const input = useRef<HTMLInputElement>(null);
  const targetHeading = useRef<HTMLHeadingElement>(null);
  const open = (id: ExplorerMenu) => active && menu === id;
  const search = query.trim().toLowerCase();
  const filtered = useMemo(() => entries.filter(({ name, description, code, keywords }) =>
    `${name} ${description} ${code ?? ''} ${keywords ?? ''}`.toLowerCase().includes(search)), [entries, search]);

  useEffect(() => {
    if (active && menu === 'directory' && !busy && window.matchMedia('(pointer: fine)').matches) {
      input.current?.focus({ preventScroll: true });
    }
  }, [active, busy, menu]);

  useEffect(() => {
    setMenu(current => current === 'directory' ? 'target' : current);
  }, [scope]);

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
    <section className="viewer explorer" hidden={!active && !pending} data-pending={pending} inert={pending} aria-labelledby="explorer-title"
      onKeyDown={event => {
        if (event.key !== 'Escape' || !menu) return;
        event.preventDefault();
        buttons.current[menu]?.focus();
        setMenu(null);
      }}>
      <div className="scene-heading">
        <h1 id="explorer-title" data-page-heading tabIndex={-1}>{title}</h1>
        <p>{subtitle}</p>
        <p className="scene-build-label" title={buildInfo.revision ?? 'Git 정보 없음'}>{buildLabel}</p>
      </div>
      <div className="stage explorer-stage">
        {children}
      </div>
      {active && overlay}
      <div className="explorer-footer">
        <nav className="explorer-bar" aria-label="탐색 메뉴">
          {menus.map(({ id, label, icon }) => (
            <button key={id} type="button" ref={element => { buttons.current[id] = element; }}
              disabled={id === 'directory' && busy} aria-controls={`explorer-${id}`} aria-expanded={open(id)}
              onClick={() => {
                if (id === 'directory' && menu !== id) setQuery('');
                setMenu(menu === id ? null : id);
              }}>
              <span className={icon} aria-hidden="true" />{label}
            </button>
          ))}
        </nav>
      </div>
      <section className="explorer-menu-panel explorer-target hud-panel" id="explorer-target" aria-labelledby="explorer-target-title"
        hidden={!open('target')}>
        <div className="explorer-target-heading">
          {target.icon}
          <div>
            <p className="planet-code">{target.code}</p>
            <h2 id="explorer-target-title" ref={targetHeading} tabIndex={-1}>{target.name}</h2>
          </div>
        </div>
        <p className="target-meta" title={target.metadata}>{target.metadata}</p>
        <div className="explorer-actions" inert={busy}>
          <a className="explorer-primary" href={target.primary.href}>{target.primary.label}</a>
          <a className="details-link" href={target.secondary.href}>{target.secondary.label}</a>
        </div>
      </section>
      <section className="explorer-menu-panel explorer-tools hud-panel" id="explorer-camera" aria-label="시점 조작"
        hidden={!open('camera')}>
        <div className="explorer-camera-row">
          {scale && <div className="galaxy-scale" aria-label={scale.label}>
            <span style={{ width: scale.width }} />{scale.label}
          </div>}
          {timeControl}
          <CameraControls label="시점 조작" disabled={busy || !camera.enabled} atMin={camera.atMin} atMax={camera.atMax}
            onZoom={onZoom} onReset={onReset} />
        </div>
        <p className="explorer-help" id="explorer-help">{help}</p>
        {extra}
      </section>
      <section className="explorer-menu-panel explorer-settings hud-panel" id="explorer-settings"
        aria-labelledby="graphics-settings-title" hidden={!open('settings')}>
        {settingsPanel}
        <div className="build-details" aria-label="실행 버전 정보">
          <strong>실행 버전</strong>
          <span>{buildLabel}</span>
          <code>{buildInfo.revision ?? 'Git 커밋 확인 불가'}</code>
          <span>{buildInfo.mode === 'dev' ? '개발 서버 시작' : '빌드 생성'}: {buildTime}</span>
          <span>{buildInfo.dirty === null ? '작업 트리 상태 확인 불가' : buildInfo.dirty ? '* 커밋되지 않은 변경 포함' : '커밋된 소스'}</span>
        </div>
      </section>
      <section className="explorer-menu-panel explorer-directory hud-panel" id="explorer-directory" aria-label="관측 대상 목록"
        hidden={!open('directory')} inert={busy}>
        <input ref={input} aria-label="관측 대상 검색" type="search" placeholder="이름, 코드, 유형 검색" value={query}
          onChange={event => setQuery(event.currentTarget.value)}
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing || filtered.length !== 1) return;
            event.preventDefault();
            select(filtered[0]);
          }} />
        {open('directory') && <ul className="explorer-results">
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
        {open('directory') && filtered.length === 0 && <p role="status">일치하는 대상이 없습니다.</p>}
      </section>
    </section>
  );
}
