const scope = new URL(self.registration.scope);
const index = new URL('index.html', scope);
const assets = new Set(build.assets.map(path => path === 'index.html' ? scope.href : new URL(path, scope).href));
const cachePrefix = `interstellar-atlas:${scope.href}:`;
const cacheName = cachePrefix + build.version;

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    await cache.addAll([...assets].map(url => new Request(url, { cache: 'reload' })));
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names
      .filter(name => name.startsWith(cachePrefix) && name !== cacheName)
      .map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  const isAppNavigation = request.mode === 'navigate' && url.origin === scope.origin
    && (url.pathname === scope.pathname || url.pathname === index.pathname);
  const asset = isAppNavigation ? scope.href : url.href;
  if (!assets.has(asset)) return;

  // Keep the HTML and its hashed assets on the same build until the next worker activates.
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    return (await cache.match(asset)) ?? fetch(request);
  })());
});
