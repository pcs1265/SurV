const scope = new URL(self.registration.scope);
const index = new URL('index.html', scope);
const assetDirectory = new URL('assets/', scope).href;
const assets = new Set(build.assets.map(path => path === 'index.html' ? scope.href : new URL(path, scope).href));
const cachePrefix = `interstellar-atlas:${scope.href}:`;
const cacheName = cachePrefix + build.version;

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await cache.addAll([...assets].map(url => new Request(url, { cache: 'reload' })));
    await self.skipWaiting();
  })());
});

async function olderCaches() {
  return (await caches.keys()).filter(name => name.startsWith(cachePrefix) && name !== cacheName);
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
  let response;
  try {
    response = await fetch(request, { cache: 'no-cache' });
    if (response.status < 500) return response;
  } catch {
    // The app remains available from the last complete precache while offline.
  }
  return (await caches.match(scope.href, { cacheName })) ?? response ?? Response.error();
}

async function loadAsset(request) {
  const cached = await caches.match(request, { cacheName });
  if (cached) return cached;

  if (request.url.startsWith(assetDirectory)) {
    const previous = (await olderCaches()).at(-1);
    if (previous) {
      const cachedChunk = await caches.match(request, { cacheName: previous });
      if (cachedChunk) return cachedChunk;
    }
  }

  return fetch(request);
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
