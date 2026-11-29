/* Static-only PWA worker. Never cache API, auth, HTML app routes, or private data. */
'use strict';

const CACHE_PREFIX = 'uktech-static-';
const CACHE_NAME = `${CACHE_PREFIX}v1`;
const SAFE_STATIC_FILES = [
  '/offline.html',
  '/manifest.webmanifest',
  '/icons/utu-192.png',
  '/icons/utu-512.png',
  '/icons/utu-maskable-512.png',
];
const HASHED_ASSET = /^\/assets\/[A-Za-z0-9._/-]*-[A-Za-z0-9_-]{8,}\.(?:js|css|woff2?|ttf|otf|png|jpe?g|webp|svg)$/i;

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(SAFE_STATIC_FILES)));
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME).map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET' || request.headers.has('authorization')) return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;

  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(async () => {
      const cache = await caches.open(CACHE_NAME);
      return (await cache.match('/offline.html')) || new Response('Offline', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
    }));
    return;
  }

  if (SAFE_STATIC_FILES.includes(url.pathname)) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(url.pathname);
      if (cached) return cached;
      return fetch(request);
    })());
    return;
  }

  if (!HASHED_ASSET.test(url.pathname)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(request, { ignoreSearch: false });
    if (cached) return cached;
    const safeRequest = new Request(request.url, { method: 'GET', mode: 'same-origin', credentials: 'omit', cache: 'no-cache' });
    const response = await fetch(safeRequest);
    const contentType = response.headers.get('content-type') || '';
    if (response.ok && !response.headers.has('set-cookie') && !contentType.includes('text/html')) await cache.put(request, response.clone());
    return response;
  })());
});
