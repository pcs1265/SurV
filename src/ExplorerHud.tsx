import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CameraControls } from './CameraControls';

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

export function ExplorerHud({ active, pending, busy, title, subtitle, scope, target, entries, selectedId, onSelect,
  camera, onZoom, onReset, scale, help, timeControl, extra, children }: {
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
  children: ReactNode;
}) {
  const [searchScope, setSearchScope] = useState<string>();
  const [query, setQuery] = useState('');
  const toggle = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const targetHeading = useRef<HTMLHeadingElement>(null);
  const open = active && searchScope === scope;
  const search = query.trim().toLowerCase();
  const filtered = useMemo(() => entries.filter(({ name, description, code, keywords }) =>
    `${name} ${description} ${code ?? ''} ${keywords ?? ''}`.toLowerCase().includes(search)), [entries, search]);

  useEffect(() => {
    if (open && !busy) input.current?.focus({ preventScroll: true });
  }, [busy, open]);

  useEffect(() => {
    if (busy || !active || (searchScope && searchScope !== scope)) setSearchScope(undefined);
  }, [active, busy, scope, searchScope]);

  function select(entry: TargetEntry) {
    setSearchScope(undefined);
    if (entry.href) {
      window.location.hash = entry.href;
    } else {
      onSelect(entry.id);
      requestAnimationFrame(() => targetHeading.current?.focus({ preventScroll: true }));
    }
  }

  return (
    <section className="viewer explorer" hidden={!active && !pending} data-pending={pending} inert={pending} aria-labelledby="explorer-title">
      <div className="scene-heading">
        <div>
          <h1 id="explorer-title" data-page-heading tabIndex={-1}>{title}</h1>
          <p>{subtitle}</p>
        </div>
        <button ref={toggle} className="details-link hud-button explorer-search-toggle" type="button"
          disabled={busy} aria-controls="explorer-directory" aria-expanded={open}
          onClick={() => {
            if (!open) setQuery('');
            setSearchScope(open ? undefined : scope);
          }}>
          <span className="search-icon" aria-hidden="true" />{open ? '검색 닫기' : '대상 검색'}
        </button>
      </div>
      <div className="stage explorer-stage">
        {children}
      </div>
      <div className="explorer-footer">
        <section className="explorer-target hud-panel" aria-labelledby="explorer-target-title">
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
        <div className="explorer-tools">
          {extra}
          <div className="explorer-camera-row">
            {scale && <div className="galaxy-scale" aria-hidden="true">
              <span style={{ width: scale.width }} />{scale.label}
            </div>}
            {timeControl}
            <CameraControls label="시점 조작" disabled={busy || !camera.enabled} atMin={camera.atMin} atMax={camera.atMax}
              onZoom={onZoom} onReset={onReset} />
          </div>
          <p className="explorer-help" id="explorer-help">{help}</p>
        </div>
      </div>
      <section className="explorer-directory hud-panel" id="explorer-directory" aria-label="관측 대상 목록" hidden={!open} inert={busy}
        onKeyDown={event => {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          setSearchScope(undefined);
          toggle.current?.focus();
        }}>
        <input ref={input} aria-label="관측 대상 검색" type="search" placeholder="이름, 코드, 유형 검색" value={query}
          onChange={event => setQuery(event.currentTarget.value)}
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing || filtered.length !== 1) return;
            event.preventDefault();
            select(filtered[0]);
          }} />
        {open && <ul className="explorer-results">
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
                  if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) setSearchScope(undefined);
                }}>{label}</a>
              : <button type="button" aria-pressed={id === selectedId} onClick={() => select(entry)}>{label}</button>}
            </li>;
          })}
        </ul>}
        {open && filtered.length === 0 && <p role="status">일치하는 대상이 없습니다.</p>}
      </section>
    </section>
  );
}
