import { useEffect, useState } from 'react';

export function FullscreenButton() {
  const [active, setActive] = useState(() => Boolean(document.fullscreenElement));
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const update = () => {
      setActive(Boolean(document.fullscreenElement));
      setFailed(false);
    };
    document.addEventListener('fullscreenchange', update);
    return () => document.removeEventListener('fullscreenchange', update);
  }, []);

  if (!document.fullscreenEnabled) return null;

  async function toggleFullscreen() {
    setFailed(false);
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      setFailed(true);
    }
  }

  return (
    <div className="fullscreen-control">
      <button type="button" className="icon-button fullscreen-button" aria-label="전체 화면"
        aria-pressed={active} title={active ? '전체 화면 종료' : '전체 화면'} onClick={toggleFullscreen}>
        <span className="fullscreen-icon" aria-hidden="true"><i /><i /><i /><i /></span>
      </button>
      <span role="status" className={failed ? 'fullscreen-status' : 'visually-hidden'}>
        {failed ? '전체 화면 모드를 변경할 수 없습니다.' : ''}
      </span>
    </div>
  );
}
