const APP_VERSION = '7.1.0';
const CACHE_NAME = `lean-abs-coach-v${APP_VERSION}`;
const indexUrl = new URL('./index.html', self.registration.scope);
const startUrl = new URL('./', self.registration.scope);
const CORE_ASSETS = [
  './manifest.webmanifest',
  './icon.svg',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-512.png',
  './apple-touch-icon.png',
  './favicon-32.png'
];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const index = await fetch(indexUrl, {cache:'reload'});
    if (!index.ok || !(await index.clone().text()).includes(`const APP_VERSION = '${APP_VERSION}'`)) {
      throw new Error('The app shell is unavailable for this version');
    }
    const cache = await caches.open(CACHE_NAME);
    await cache.addAll(CORE_ASSETS.map(asset => new Request(asset,{cache:'reload'})));
    await cache.put(indexUrl, index);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith('lean-abs-coach-') && key !== CACHE_NAME).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== indexUrl.origin) return;

  if (event.request.mode === 'navigate' &&
      (url.pathname === startUrl.pathname || url.pathname === indexUrl.pathname)) {
    event.respondWith((async () => {
      try {
        const fresh = await fetch(event.request,{cache:'no-store'});
        if (fresh.ok) return fresh;
      } catch (e) {}
      const cache = await caches.open(CACHE_NAME);
      return (await cache.match(indexUrl)) || new Response('Offline', {status:503});
    })());
    return;
  }

  if (!CORE_ASSETS.some(asset => url.href === new URL(asset, startUrl).href)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    return (await cache.match(event.request)) || fetch(event.request);
  })());
});
