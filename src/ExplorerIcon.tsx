const drawings = {
  target: <><circle cx="12" cy="12" r="7.5"/><circle cx="12" cy="12" r="2"/><path d="M12 1v4m0 14v4M1 12h4m14 0h4"/></>,
  directory: <><circle cx="10.5" cy="10.5" r="7"/><path d="m16 16 5 5"/></>,
  camera: <><path d="M2 12Q12 -3 22 12Q12 27 2 12Z"/><circle cx="12" cy="12" r="3.5"/></>,
  settings: <><path d="M3 7h5m4 0h9M3 17h9m4 0h5"/><circle cx="10" cy="7" r="2.5"/><circle cx="14" cy="17" r="2.5"/></>,
  orbit: <><circle cx="12" cy="12" r="7.5"/><ellipse cx="12" cy="12" rx="12" ry="3.4" transform="rotate(-32 12 12)"/><circle cx="19" cy="4" r="1" fill="currentColor"/></>,
  info: <><circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-9v.5"/></>,
  list: <path d="M4 5h1m4 0h11M4 12h1m4 0h11M4 19h1m4 0h11"/>,
};

export function ExplorerIcon({ name }: { name: keyof typeof drawings }) {
  return <svg className="explorer-icon" width="20" height="20" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {drawings[name]}
  </svg>;
}
