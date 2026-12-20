import { useEffect, useState } from 'react';
import { desktopWindow, fullscreenController } from './platform';

export function FullscreenButton() {
  const [controller] = useState(() => fullscreenController(document, window, desktopWindow(window, import.meta.env.MODE)));
  const [pending, setPending] = useState(false);
  const [active, setActive] = useState(() => Boolean(document.fullscreenElement));
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    let revision = 0;
    const update = async () => {
      const current = ++revision;
      try {
        const value = await controller.isActive();
        if (alive && current === revision) setActive(value);
      } catch {
        if (alive && current === revision) setFailed(true);
      }
    };
    void update();
    const unsubscribe = controller.subscribe(update);
    return () => { alive = false; unsubscribe(); };
  }, [controller]);

  if (!controller.supported) return null;

  async function toggleFullscreen() {
    setFailed(false);
    setPending(true);
    try {
      await controller.toggle();
      setActive(await controller.isActive());
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="fullscreen-control">
      <button type="button" className="icon-button fullscreen-button" aria-label="전체 화면"
        aria-pressed={active} disabled={pending} title={active ? '전체 화면 종료' : '전체 화면'} onClick={toggleFullscreen}>
        <span className="fullscreen-icon" aria-hidden="true"><i /><i /><i /><i /></span>
      </button>
      <span role="status" className={failed ? 'fullscreen-status' : 'visually-hidden'}>
        {failed ? '전체 화면 모드를 변경할 수 없습니다.' : ''}
      </span>
    </div>
  );
}
