import type { ReactNode } from 'react';

export function CameraControls({ label, disabled = false, atMin, atMax, onZoom, onReset, children }: {
  label: string;
  disabled?: boolean;
  atMin: boolean;
  atMax: boolean;
  onZoom: (direction: -1 | 1) => void;
  onReset: () => void;
  children?: ReactNode;
}) {
  return (
    <div className="controls camera-controls" role="group" aria-label={label}>
      {children}
      <button type="button" aria-label="축소" title="축소" disabled={disabled || atMin} onClick={() => onZoom(-1)}>−</button>
      <button type="button" aria-label="확대" title="확대" disabled={disabled || atMax} onClick={() => onZoom(1)}>+</button>
      <button type="button" aria-label="시점 초기화" title="시점 초기화" disabled={disabled} onClick={onReset}>
        <span className="reset-icon" aria-hidden="true" />
      </button>
    </div>
  );
}
