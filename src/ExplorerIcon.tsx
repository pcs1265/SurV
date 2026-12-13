const drawings = {
  asteroid: <><path d="m3 9 5-6 9 1 5 8-4 7-9 2-6-5z"/><circle cx="9" cy="10" r="2"/><path d="m14 16 2-2"/></>,
  comet: <><path d="M4 12 20 3l-8 16M10 14l5-5"/><circle cx="8" cy="16" r="5"/></>,
  layers: <><path d="m2 7 10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5"/></>,
  list: <><path d="M9 5h12M9 12h12M9 19h12M3 5h1M3 12h1M3 19h1"/></>,
  info: <><circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-9v.5"/></>,
  target: <><circle cx="12" cy="12" r="7.5"/><circle cx="12" cy="12" r="2"/><path d="M12 1v4m0 14v4M1 12h4m14 0h4"/></>,
  directory: <><circle cx="10.5" cy="10.5" r="7"/><path d="m16 16 5 5"/></>,
  camera: <><path d="M2 12Q12 -3 22 12Q12 27 2 12Z"/><circle cx="12" cy="12" r="3.5"/></>,
  settings: <><path d="M3 7h5m4 0h9M3 17h9m4 0h5"/><circle cx="10" cy="7" r="2.5"/><circle cx="14" cy="17" r="2.5"/></>,
  orbit: <><circle cx="12" cy="12" r="7.5"/><ellipse cx="12" cy="12" rx="12" ry="3.4" transform="rotate(-32 12 12)"/><circle cx="19" cy="4" r="1" fill="currentColor"/></>,
};

export function ExplorerIcon({ name }: { name: keyof typeof drawings }) {
  return <svg className="explorer-icon" width="20" height="20" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {drawings[name]}
  </svg>;
}
