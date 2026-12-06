const scope = new URL(self.registration.scope);
const index = new URL('index.html', scope);
const assetDirectory = new URL('assets/', scope).href;
const assets = new Set(build.assets.map(path => path === 'index.html' ? scope.href : new URL(path, scope).href));
const cachePrefix = `surv:${scope.href}:`;
// Retain compatibility with cached chunks from the release before the rename.
const legacyCachePrefix = `interstellar-atlas:${scope.href}:`;
const cacheName = cachePrefix + build.version;

function hasExpectedContentType(pathname, response) {
  const contentType = response.headers.get('content-type') ?? '';
  if (pathname.endsWith('.js')) return /(java|ecma)script/i.test(contentType);
  if (pathname.endsWith('.css')) return /^text\/css\b/i.test(contentType);
  return true;
}

async function fetchBuildFile(url) {
  const isShell = url === scope.href;
  const source = new URL(isShell ? scope : url);
  if (isShell) source.searchParams.set('release', build.version);
  const response = await fetch(source, { cache: 'reload' });
  if (!response.ok) throw new Error(`Could not cache ${source.pathname}`);

  if (!hasExpectedContentType(source.pathname, response)) {
    throw new Error(`Unexpected content type for ${source.pathname}`);
  }
  if (isShell) {
    const html = await response.clone().text();
    const entry = html.match(/<script\b[^>]*\btype="module"[^>]*\bsrc="([^"]+)"/i)?.[1];
    const styles = [...html.matchAll(/<link\b[^>]*\brel="stylesheet"[^>]*\bhref="([^"]+)"/gi)];
    if (!entry || ![entry, ...styles.map(match => match[1])].every(path => assets.has(new URL(path, scope).href))) {
      throw new Error('App shell does not match this release');
    }
  }
  return [url, response];
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const files = await Promise.all([...assets].map(fetchBuildFile));
    const cache = await caches.open(cacheName);
    await Promise.all(files.map(([url, response]) => cache.put(url, response)));
    await self.skipWaiting();
  })());
});

async function olderCaches() {
  return (await caches.keys()).filter(name => (name.startsWith(cachePrefix) || name.startsWith(legacyCachePrefix)) && name !== cacheName);
}

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    // Open tabs can still request a lazy-loaded chunk from the previous build.
    const previous = await olderCaches();
    await Promise.all(previous.slice(0, -1).map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

async function loadPage(request) {
  try {
    return await fetch(request, { cache: 'reload' });
  } catch (error) {
    const cached = await caches.match(scope.href, { cacheName });
    if (cached) return cached;
    throw error;
  }
}

async function findCachedAsset(request) {
  const cached = await caches.match(request, { cacheName });
  if (cached) return cached;

  if (request.url.startsWith(assetDirectory)) {
    const previous = (await olderCaches()).at(-1);
    if (previous) {
      const cachedChunk = await caches.match(request, { cacheName: previous });
      if (cachedChunk) return cachedChunk;
    }
  }
}

async function loadAsset(request) {
  let response;
  try {
    response = await fetch(request, { cache: 'reload' });
  } catch (error) {
    const cached = await findCachedAsset(request);
    if (cached) return cached;
    throw error;
  }

  const { pathname } = new URL(request.url);
  // Tabs from an earlier release can still need a fingerprinted file that has left the server.
  const fingerprinted = request.url.startsWith(assetDirectory) && /-[\w-]{8}\.[^/]+$/.test(pathname);
  if (fingerprinted && (response.status === 404 || response.status === 410 || !hasExpectedContentType(pathname, response))) {
    return await findCachedAsset(request) ?? response;
  }
  return response;
}

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  const isAppNavigation = request.mode === 'navigate' && url.origin === scope.origin
    && (url.pathname === scope.pathname || url.pathname === index.pathname);
  if (isAppNavigation) event.respondWith(loadPage(request));
  else if (assets.has(url.href) || url.href.startsWith(assetDirectory)) event.respondWith(loadAsset(request));
});
