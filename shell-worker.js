// Кэшируется только уже запрошенная оболочка под /app/.
const scope = self.registration.scope;
const cacheName = 'listenloop-shell-v1-' + new URL(scope).pathname;
const announcement = new URL('assets/assets/catalog/voice/passage-sulafat.mp3', scope).href;
self.addEventListener('install', event => event.waitUntil((async () => {
  // The announcement belongs to every lesson, including entirely local imports.
  const cache = await caches.open(cacheName);
  if (!await cache.match(announcement)) await cache.add(announcement);
  await self.skipWaiting();
})()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

function isShell(path) {
  return (path.startsWith('assets/assets/catalog/') && path.endsWith('.json')) ||
    /^(?:main\.dart|flutter(?:_bootstrap)?\.js|canvaskit\/|assets\/(?:AssetManifest|FontManifest|fonts\/|packages\/|assets\/fonts\/)|imports\/library\.js|offline\.js)/.test(path);
}

self.addEventListener('message', event => {
  if (event.data?.type !== 'remember-shell') return;
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    const index = new URL('index.html', scope).href;
    const urls = new Set([index, ...event.data.urls.filter(url =>
      url.startsWith(scope) && isShell(url.slice(scope.length).split('?')[0]))]);
    await Promise.allSettled([...urls].map(async url => {
      const response = await fetch(url, {cache: 'force-cache'});
      if (response.ok) await cache.put(url, response);
    }));
  })());
});

self.addEventListener('fetch', event => {
  const {request} = event;
  if (request.method !== 'GET' || !request.url.startsWith(scope)) return;
  if (request.url === announcement) {
    event.respondWith(serveAnnouncement(request));
    return;
  }
  if (request.headers.has('Range')) return;
  const path = request.url.slice(scope.length).split('?')[0];
  const screen = /^(?:recording\/[a-z0-9-]+|(?:lesson|settings)\/[a-z0-9-]+(?:\/saved\/(?:key-(?:text-)?)?\d+)?|profile(?:\/(?:added|favorites|saved))?|settings)\/?$/;
  const navigation = request.mode === 'navigate' &&
    (path === '' || path === 'index.html' || screen.test(path));
  if (!navigation && !isShell(path)) return;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName).catch(() => null);
    if (!cache) return fetch(request);
    const key = navigation ? new URL('index.html', scope).href : request;
    try {
      const response = await fetch(request);
      if (response.ok) {
        try { await cache.put(key, response.clone()); } catch { /* No free storage. */ }
      }
      return response;
    } catch (error) {
      const cached = await cache.match(key);
      if (cached) return cached;
      throw error;
    }
  })());
});

async function serveAnnouncement(request) {
  const cache = await caches.open(cacheName).catch(() => null);
  const full = await cache?.match(announcement);
  if (!full) return fetch(request);
  const range = request.headers.get('Range');
  const validator = request.headers.get('If-Range');
  if (!range || (validator && (validator.startsWith('W/') ||
      (validator !== full.headers.get('ETag') && validator !== full.headers.get('Last-Modified'))))) return full;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(range.trim());
  // HTTP permits a full response for malformed or multipart range requests.
  if (!match || (!match[1] && !match[2])) return full;
  const data = await full.blob();
  const start = match[1] ? Number(match[1]) : Math.max(0, data.size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(data.size - 1, Number(match[2])) : data.size - 1;
  const headers = new Headers(full.headers);
  headers.delete('Content-Encoding');
  headers.set('Accept-Ranges', 'bytes');
  if (start > end) {
    headers.set('Content-Range', 'bytes */' + data.size);
    headers.set('Content-Length', '0');
    return new Response(null, {status: 416, headers});
  }
  headers.set('Content-Range', 'bytes ' + start + '-' + end + '/' + data.size);
  headers.set('Content-Length', String(end - start + 1));
  return new Response(data.slice(start, end + 1), {status: 206, headers});
}
