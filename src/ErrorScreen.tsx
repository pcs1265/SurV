import { useEffect, useRef } from 'react';

export function ErrorScreen({ title, message, detail, recovering = false, onRetry }: {
  title: string;
  message: string;
  detail?: string;
  recovering?: boolean;
  onRetry: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (!recovering) document.title = `${title} · 성간 항로`;
    heading.current?.focus({ preventScroll: true });
  }, [title, recovering]);

  return (
    <div className={recovering ? 'error-overlay' : 'error-page'}>
      <section className="error-screen" aria-label={title}>
        <div role={recovering ? 'status' : 'alert'}>
          <h1 ref={heading} tabIndex={-1}>{title}</h1>
          <p>{message}</p>
        </div>
        {detail && (
          <details className="error-details">
            <summary>오류 세부 정보</summary>
            <pre>{detail}</pre>
          </details>
        )}
        <button type="button" className="details-link" onClick={onRetry}>다시 시도</button>
      </section>
    </div>
  );
}

export function describeError(error: unknown) {
  try {
    const detail = error instanceof Error ? error.stack || error.message : String(error);
    return detail || '오류 메시지가 없습니다.';
  } catch {
    return '오류 메시지를 표시할 수 없습니다.';
  }
}
