import { useEffect, useState } from 'react';
import type { StartupProgress } from './startup-assets';

// The numbered stages describe real renderer milestones, not estimated time.
const stages = [
  '렌더링 엔진 초기화',
  '공통 셰이더 사전 컴파일',
  '공통 GPU 리소스 생성',
  '행성 지형 및 대기 데이터 준비',
  '첫 화면 준비',
];
const number = new Intl.NumberFormat('ko-KR');

export function StartupScreen({ progress, exiting, onExited }: {
  progress: StartupProgress;
  exiting: boolean;
  onExited: () => void;
}) {
  const compiling = progress.shaderTask !== undefined;
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (!compiling) return;
    const start = performance.now();
    setElapsed(0);
    const timer = window.setInterval(() => setElapsed(Math.floor((performance.now() - start) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [compiling]);
  const step = progress.ready ? stages.length : Math.max(1, stages.indexOf(progress.label) + 1);
  const measured = !progress.ready && progress.total !== undefined && progress.total > 0;
  const total = measured ? progress.total! : 0;
  const completed = Math.max(0, Math.min(total, progress.completed ?? 0));
  const percent = measured ? Math.floor(100 * completed / total) : undefined;

  return (
    <section className="startup-screen" data-exiting={exiting} aria-label="SurV 시작"
      onAnimationEnd={event => {
        if (exiting && event.target === event.currentTarget && event.animationName === 'startup-reveal') onExited();
      }}>
      <div className="startup-content">
        <h1>SurV</h1>
        <div className="startup-console">
          <div className="startup-meta">
            <span>관측 준비</span>
            <span aria-label={`전체 5단계 중 ${step}단계`}>{String(step).padStart(2, '0')} / 05</span>
          </div>
          <div className="startup-stages" aria-hidden="true">
            {stages.map((stage, index) => <i key={stage} className={exiting || index + 1 < step ? 'is-done' : index + 1 === step ? 'is-current' : undefined} />)}
          </div>
          <p className="startup-label" role="status">{exiting ? '탐사 준비 완료' : progress.label}</p>
          <div className="startup-progress" role="progressbar"
            aria-label={exiting ? '탐사 준비 완료' : compiling ? '셰이더 컴파일 진행률' : measured ? '행성 리소스 준비 진행률' : progress.label}
            aria-valuemin={0} aria-valuemax={exiting ? 1 : measured ? total : undefined}
            aria-valuenow={exiting ? 1 : measured ? completed : undefined}
            data-measured={exiting || measured}>
            <span aria-hidden="true" className="startup-progress-fill"
              style={exiting || measured ? { transform: `scaleX(${exiting ? 1 : completed / total})` } : undefined} />
          </div>
          <p className="startup-hint">{compiling && <span>{progress.shaderTask || '완료'} · {elapsed}초</span>}{exiting ? '탐사를 시작합니다.' : measured
            ? `${number.format(completed)} / ${number.format(total)} · ${percent}%`
            : progress.ready ? '탐사 화면을 표시하는 중입니다.' : '탐사를 위한 시스템을 준비하고 있습니다.'}</p>
        </div>
      </div>
    </section>
  );
}
