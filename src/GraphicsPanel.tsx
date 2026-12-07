import { useEffect, useState } from 'react';
import { defaultGraphicsSettings, graphicsPresets, graphicsQuality, renderScales,
  type GraphicsQuality, type GraphicsQualityOptions, type GraphicsSettings } from './graphics-settings';
import type { SpaceRenderer } from './space-renderer';

const qualityLabels = { low: '낮음', medium: '중간', high: '높음' } as const;
const qualityLevels = Object.keys(qualityLabels) as GraphicsQuality[];

export function GraphicsPanel({ settings, onChange }: {
  settings: GraphicsSettings;
  onChange: (settings: GraphicsSettings) => void;
}) {
  const quality = settings.quality;
  const preset = graphicsQuality(quality);
  const updateQuality = (changes: Partial<GraphicsQualityOptions>) =>
    onChange({ ...settings, quality: { ...quality, ...changes } });

  return (
    <>
      <label className="graphics-option">
        <span>그래픽 품질</span>
        <select name="graphics-preset" value={preset}
          onChange={event => updateQuality(graphicsPresets[event.currentTarget.value as GraphicsQuality])}>
          {qualityLevels.map(level => <option key={level} value={level}>{qualityLabels[level]}</option>)}
          {preset === 'custom' && <option value="custom" disabled>사용자 지정</option>}
        </select>
      </label>
      <details className="graphics-quality-details">
        <summary>그래픽 품질 상세 설정</summary>
        <label className="graphics-option">
          <span>해상도<small>네이티브 너비와 높이 기준</small></span>
          <select name="render-scale" value={quality.renderScale}
            onChange={event => updateQuality({ renderScale: Number(event.currentTarget.value) as GraphicsQualityOptions['renderScale'] })}>
            {renderScales.map(scale => <option key={scale} value={scale}>{scale}%</option>)}
          </select>
        </label>
        <label className="graphics-option">
          <span>렌더링 디테일<small>대기·블랙홀 광선 샘플</small></span>
          <select name="atmosphere-detail" value={quality.atmosphere}
            onChange={event => updateQuality({ atmosphere: event.currentTarget.value as GraphicsQuality })}>
            {qualityLevels.map(level => <option key={level} value={level}>{qualityLabels[level]}</option>)}
          </select>
        </label>
        <label className="graphics-option">
          <span>은하 볼륨 품질<small>은하의 확산광과 먼지층</small></span>
          <select name="galaxy-volume" value={quality.galaxyVolume}
            onChange={event => updateQuality({ galaxyVolume: event.currentTarget.value as GraphicsQuality })}>
            {qualityLevels.map(level => <option key={level} value={level}>{qualityLabels[level]}</option>)}
          </select>
        </label>
        <label className="graphics-option">
          <span>안티앨리어싱<small>지원되는 장면의 가장자리 보정</small></span>
          <input name="multisample" type="checkbox" checked={quality.multisample}
            onChange={event => updateQuality({ multisample: event.currentTarget.checked })} />
        </label>
        <label className="graphics-option">
          <span>블룸<small>밝은 부분의 빛 번짐</small></span>
          <input name="bloom" type="checkbox" checked={quality.bloom}
            onChange={event => updateQuality({ bloom: event.currentTarget.checked })} />
        </label>
        <label className="graphics-option">
          <span>구름 세부 무늬</span>
          <input name="cloud-detail" type="checkbox" checked={quality.cloudDetail}
            onChange={event => updateQuality({ cloudDetail: event.currentTarget.checked })} />
        </label>
      </details>
      <label className="graphics-option">
        <span>성능 오버레이<small>프레임 시간과 그래픽 상태</small></span>
        <input type="checkbox" checked={settings.performanceOverlay}
          onChange={event => onChange({ ...settings, performanceOverlay: event.currentTarget.checked })} />
      </label>
      <label className="graphics-option">
        <span>노출 모드<small>천체별 밝기 보정 또는 물리 기반 노출</small></span>
        <select name="exposure-mode" value={settings.exposureMode}
          onChange={event => onChange({ ...settings, exposureMode: event.currentTarget.value as GraphicsSettings['exposureMode'] })}>
          <option value="hdr">HDR · 천체별 밝기 보정</option>
          <option value="auto">Auto · 자동 노출</option>
          <option value="manual">Manual · 수동 노출</option>
        </select>
      </label>
      {settings.exposureMode === 'manual' && <label className="graphics-option">
        <span>노출 보정<small>{settings.exposureEV > 0 ? '+' : ''}{settings.exposureEV.toFixed(1)} EV</small></span>
        <input type="range" min={-24} max={24} step={0.5} value={settings.exposureEV}
          onChange={event => onChange({ ...settings, exposureEV: Number(event.currentTarget.value) })} />
      </label>}
      <button className="graphics-reset" type="button" onClick={() => onChange(defaultGraphicsSettings)}>기본값 복원</button>
    </>
  );
}

const milliseconds = (value: number | undefined) => value === undefined ? '—' : `${value.toFixed(1)} ms`;

export function PerformanceOverlay({ renderer, settings, target, scene }: {
  renderer?: SpaceRenderer;
  settings: GraphicsSettings;
  target: string;
  scene: string;
}) {
  const [sample, setSample] = useState<{
    now: number;
    snapshot: ReturnType<SpaceRenderer['getPerformanceSnapshot']>;
  }>();
  const [copyStatus, setCopyStatus] = useState('');
  const [manualCopy, setManualCopy] = useState('');

  useEffect(() => {
    const read = () => setSample({ now: performance.now(), snapshot: renderer?.getPerformanceSnapshot() });
    read();
    const timer = window.setInterval(read, 500);
    return () => window.clearInterval(timer);
  }, [renderer]);

  const snapshot = sample?.snapshot;
  const gpu = snapshot?.gpu.timing;
  const age = sample && snapshot ? Math.max(0, sample.now - snapshot.frameTime) : undefined;
  const interval = snapshot?.interval;
  const idle = age !== undefined && age > Math.max(1250, Math.min(5000, (interval ?? 0) * 2.5));
  const fps = idle ? '대기' : interval && interval > 0 ? `${(1000 / interval).toFixed(1)} FPS` : '—';
  const cadence = idle ? undefined : snapshot?.cadence;
  const count = (value?: number) => value?.toLocaleString('ko-KR') ?? '—';
  const completion = snapshot?.completion;
  const completionFps = completion && !completion.available ? '측정 미지원'
    : completion?.fps === undefined ? '—' : `${completion.fps.toFixed(1)} FPS`;
  const pending = completion?.available ? `${completion.pending}개` : '—';
  const buffer = snapshot ? `${snapshot.width} × ${snapshot.height}px · DPR ${snapshot.pixelRatio.toFixed(2)}` : '—';
  const appliedScale = snapshot === undefined ? '—' : `${snapshot.renderScale}% 기준 · ${snapshot.appliedScale}% 적용`;
  const gpuTotal = snapshot && !snapshot.gpu.supported ? '측정 미지원' : milliseconds(gpu?.total);
  const exposure = snapshot?.exposure;
  const evLabel = (ev: number | undefined) => ev === undefined ? '—' : `${ev >= 0 ? '+' : ''}${ev.toFixed(2)} EV`;
  const rows = [
    ['노출 모드 / 버퍼', exposure ? `${exposure.mode.toUpperCase()} / ${exposure.buffer}` : '—'],
    ['현재 / 목표 노출', `${evLabel(exposure?.appliedEV)} / ${evLabel(exposure?.targetEV)}`],
    ['캡처 / 후처리 노출', `${evLabel(exposure?.captureEV)} / ${evLabel(exposure?.postEV)}`],
    ['Bloom 작업 버퍼', snapshot ? `${(snapshot.bloomTargetBytes / 1048576).toFixed(2)} MiB` : '—'],
    ...(snapshot?.galaxyVolumeTargetBytes !== undefined ? [['은하 볼륨 버퍼', `${(snapshot.galaxyVolumeTargetBytes / 1048576).toFixed(2)} MiB`]] : []),
    ['HDR 장면 캐시', snapshot ? snapshot.reusedCapture ? '재사용' : '새 캡처' : '—'],
    ['자동 측광 연산', exposure?.backend === 'gpu-histogram' ? 'GPU 히스토그램' : exposure?.backend === 'cpu-histogram' ? 'CPU 히스토그램' : '—'],
    ['측광 상태', exposure ? ({ failed: '실패', sampling: '측정 중', ready: '정상', waiting: '대기', fixed: '고정' }[exposure.status]) : '—'],
    ['프레임 제출', fps],
    ['프레임 간격 P95', milliseconds(cadence?.p95)],
    ['GPU 완료 감지', completionFps],
    ['완료 대기 / 지연', `${pending} / ${milliseconds(completion?.latency)}`],
    ['CPU 장면 / HDR', `${milliseconds(snapshot?.cpuScene)} / ${milliseconds(snapshot?.cpuPost)}`],
    ['GPU 장면 / HDR', `${milliseconds(gpu?.scene)} / ${milliseconds(gpu?.post)}`],
    ['GPU 합계', gpuTotal],
    ['렌더링 해상도', buffer],
    ['해상도 비율', appliedScale],
    ...(snapshot?.galaxyVolumeSize ? [
      ['은하 업스케일', snapshot.galaxyVolumeSupportUpscale ? '기하학적 경계 보존' : '원본 해상도'],
      ['별 정점 제출', `${snapshot.galaxySubmittedStars ?? '—'} / ${snapshot.galaxyTotalStars ?? '—'}`],
      ['은하 볼륨 / 광선 샘플', `${snapshot.galaxyVolumeSize[0]} × ${snapshot.galaxyVolumeSize[1]}px / ${snapshot.galaxyVolumeSamples === 64 ? '32–64' : snapshot.galaxyVolumeSamples ?? '—'}회`],
      ['은하 볼륨 재구성', snapshot.galaxyVolumeCheckerboard ? '체커보드 · 경계 직접 적분' : snapshot.galaxyVolumeTranslatedReprojection ? '이동 재투영 · 시차 검증' : snapshot.galaxyVolumeReprojection ? '재투영 · 픽셀별 검증' : '직접 적분'],
    ] : []),
    ['광선 품질 / MSAA', snapshot
      ? `${snapshot.atmosphereDetail === undefined ? '—' : Math.round(snapshot.atmosphereDetail * 100) + '%'} / ${snapshot.samples ? snapshot.samples + '×' : '끔'}` : '—'],
  ];
  const detailRows = [
    ['프레임 간격 평균 / 최대', `${milliseconds(cadence?.average)} / ${milliseconds(cadence?.peak)}`],
    ['최근 2초 간격 표본', count(cadence?.count)],
    ['렌더링 요청 대기', milliseconds(snapshot?.dispatchDelay)],
    ['드로 콜 장면 / HDR', `${count(snapshot?.sceneDrawCalls)} / ${count(snapshot?.postDrawCalls)}`],
    ['삼각형 / 점', `${count(snapshot?.triangles)} / ${count(snapshot?.points)}`],
    ['텍스처 / 지오메트리', `${count(snapshot?.textures)} / ${count(snapshot?.geometries)}`],
  ];

  async function copyReport() {
    const text = [
      'SurV 성능 보고서',
      `장면 — ${scene} · ${target}`,
      `경로 — ${window.location.hash || '#galaxy'}`,
      ...[...rows, ...detailRows].map(([label, value]) => `${label} — ${value}`),
      `네이티브 해상도 — ${snapshot ? `${snapshot.nativeWidth} × ${snapshot.nativeHeight}px` : '—'}`,
      `프레임 제출 간격 — ${milliseconds(interval)}`,
      `마지막 제출 경과 — ${milliseconds(age)}`,
      `마지막 완료 감지 경과 — ${milliseconds(sample && completion?.completedAt !== undefined
        ? Math.max(0, sample.now - completion.completedAt) : undefined)}`,
      `GPU 대기로 보류한 제출 요청 — ${completion?.deferred ?? '—'}`,
      `추적 상한으로 생략한 제출 — ${completion?.skipped ?? '—'}`,
      `GPU 측정 프레임 경과 — ${milliseconds(sample && gpu ? Math.max(0, sample.now - gpu.frameTime) : undefined)}`,
      `장면 상태 — ${snapshot?.flying ? '비행' : snapshot?.realtimePlayback ? '실시간 재생' : idle ? '대기' : '관측'}`,
      `설정 — 품질 ${graphicsQuality(settings.quality)} · 노출 ${settings.exposureMode}`,
      `카메라 거리 — ${snapshot?.cameraDistance?.toPrecision(4) ?? '—'} (장면 단위)`,
      `WebGL — ${snapshot?.renderer ?? '—'}`,
    ].join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setManualCopy('');
      setCopyStatus('복사됨');
    } catch {
      setManualCopy(text);
      setCopyStatus('아래 보고서에서 복사하세요.');
    }
  }

  return (
    <aside className="performance-overlay hud-panel" aria-label="성능 오버레이">
      <div className="graphics-panel-heading">
        <h2>성능</h2>
        <button type="button" disabled={!snapshot} onClick={() => void copyReport()}>보고서 복사</button>
      </div>
      <dl>
        {rows.map(([label, value]) => (
          <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
        ))}
      </dl>
      <details className="performance-details">
        <summary>상세 지표</summary>
        <dl>
          {detailRows.map(([label, value]) => (
            <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
          ))}
        </dl>
      </details>
      {copyStatus && <p role="status">{copyStatus}</p>}
      {manualCopy && <textarea aria-label="성능 보고서" value={manualCopy} readOnly
        onFocus={event => event.currentTarget.select()} />}
    </aside>
  );
}
