const retry = new URL(window.location.href);
retry.searchParams.set('retry', Date.now());
document.getElementById('boot-retry').href = retry.href;
window.addEventListener('error', event => {
  const fallback = document.getElementById('boot-error');
  if (!fallback || !fallback.hidden) return;
  const failedModule = event.target instanceof HTMLScriptElement && event.target.type === 'module';
  if (!(event instanceof ErrorEvent) && !failedModule) return;
  const detail = failedModule ? event.target.src : event.error?.stack || event.message;
  fallback.querySelector('pre').textContent = detail || '오류 메시지가 없습니다.';
  document.getElementById('boot-loading')?.setAttribute('hidden', '');
  fallback.hidden = false;
  const heading = document.getElementById('boot-title');
  document.title = `${heading.textContent} · SurV`;
  heading.focus({ preventScroll: true });
}, true);
