/**
 * eSound Service Worker
 * Strategy:
 *  - App shell (html/css/js/manifest/icons): network-first, cache fallback
 *  - /api/* (GET, except the ones below): network-first, cache fallback
 *  - /api/search, /api/recommendations, /api/up-next, /api/stream-url: network-only (require live YouTube access), fallback to offline json
 *  - /api/stream/*: not handled here (live preview audio, never cached)
 *  - /audio/*: cache-first, so downloaded songs play with no network at all
 *  - Cross-origin fonts & thumbnail images: cache-first, best-effort
 */

const VERSION = 'v5';
const SHELL_CACHE = `esound-shell-${VERSION}`;
const API_CACHE = `esound-api-${VERSION}`;
const AUDIO_CACHE = `esound-audio-${VERSION}`;
const IMAGE_CACHE = `esound-images-${VERSION}`;

const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/queue.js',
  '/app.js',
  '/styles.css',
  '/manifest.json',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-512-maskable.png'
];

const ALL_CACHES = [SHELL_CACHE, API_CACHE, AUDIO_CACHE, IMAGE_CACHE];

// --- Install: precache the app shell ---
self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      await cache.addAll(SHELL_ASSETS).catch((err) => {
        console.warn('[sw] shell precache had an issue:', err);
      });
      self.skipWaiting();
    })()
  );
});

// --- Activate: clean up old cache versions ---
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names
          .filter((n) => !ALL_CACHES.includes(n))
          .map((n) => caches.delete(n))
      );
      await self.clients.claim();
    })()
  );
});

// --- Helpers ---

async function networkFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  // Build a cache key without the Authorization header so token changes
  // don't fragment the cache and cause offline misses.
  const cacheKey = new Request(request.url, {
    method: request.method,
    headers: {}
  });
  try {
    const fresh = await fetch(request);
    // If the tunnel gives an error (e.g. 502 Bad Gateway, 504 Timeout), treat it as offline
    if (fresh && !fresh.ok && fresh.status >= 500) {
      throw new Error('Server returned 5xx error, treating as offline');
    }
    if (fresh && fresh.ok) cache.put(cacheKey, fresh.clone());
    return fresh;
  } catch (err) {
    const cached = await cache.match(cacheKey);
    if (cached) return cached;
    throw err;
  }
}

async function cacheFirst(request, cacheName, { noCors = false } = {}) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) return cached;

  const fetchReq = noCors ? new Request(request.url, { mode: 'no-cors' }) : request;
  const response = await fetch(fetchReq);
  if (response && response.status !== 206 && (response.ok || response.type === 'opaque')) {
    cache.put(request, response.clone());
  }
  return response;
}

function jsonOffline(message) {
  return new Response(JSON.stringify({ error: message, offline: true }), {
    status: 503,
    headers: { 'Content-Type': 'application/json' }
  });
}

// --- Fetch routing ---
self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  const sameOrigin = url.origin === self.location.origin;

  // Downloaded song audio
  if (sameOrigin && url.pathname.startsWith('/audio/')) {
    event.respondWith((async () => {
      const cache = await caches.open(AUDIO_CACHE);
      const cachedResponse = await cache.match(request.url);
      
      if (cachedResponse) {
        const rangeHeader = request.headers.get('range');
        if (!rangeHeader) {
          return cachedResponse;
        }

        // Handle range request by slicing the full cached response. A blob
        // slice avoids copying the whole song into memory for every request.
        const blob = await cachedResponse.blob();
        const total = blob.size;
        const [, from, to] = rangeHeader.match(/bytes=(\d*)-(\d*)/) || [];
        // "bytes=-500" means the last 500 bytes
        const start = from ? Number(from) : Math.max(0, total - Number(to || total));
        const end = from && to ? Math.min(Number(to), total - 1) : total - 1;
        if (start > end) {
          return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${total}` } });
        }

        return new Response(blob.slice(start, end + 1), {
          status: 206,
          statusText: 'Partial Content',
          headers: {
            'Content-Range': `bytes ${start}-${end}/${total}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': end - start + 1,
            'Content-Type': cachedResponse.headers.get('Content-Type') || 'audio/mpeg'
          }
        });
      }

      // Network fallback
      const response = await fetch(request);
      if (response && response.status === 200) {
        cache.put(request.url, response.clone());
      }
      return response;
    })());
    return;
  }

  // Preview audio: let the browser stream it directly, never cache it
  if (sameOrigin && url.pathname.startsWith('/api/stream/')) return;

  if (sameOrigin && url.pathname.startsWith('/api/')) {
    if (['/api/search', '/api/recommendations', '/api/up-next', '/api/stream-url'].includes(url.pathname)) {
      event.respondWith(
        fetch(request).catch(() => jsonOffline('You are offline'))
      );
      return;
    }
    event.respondWith(
      networkFirst(request, API_CACHE).catch(() => jsonOffline('You are offline'))
    );
    return;
  }

  if (sameOrigin && (request.mode === 'navigate' || SHELL_ASSETS.includes(url.pathname))) {
    event.respondWith(
      networkFirst(request.mode === 'navigate' ? new Request('/index.html') : request, SHELL_CACHE)
    );
    return;
  }

  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    event.respondWith(cacheFirst(request, SHELL_CACHE).catch(() => fetch(request)));
    return;
  }

  if (!sameOrigin && request.destination === 'image') {
    event.respondWith(
      cacheFirst(request, IMAGE_CACHE, { noCors: true }).catch(
        () => new Response(null, { status: 504 })
      )
    );
    return;
  }

  if (sameOrigin) {
    event.respondWith(networkFirst(request, SHELL_CACHE));
  }
});

// --- Messages from the page ---

let syncPaused = false;

self.addEventListener('message', (event) => {
  const data = event.data || {};

  if (data.type === 'PAUSE_SYNC') {
    syncPaused = true;
  }

  if (data.type === 'RESUME_SYNC') {
    syncPaused = false;
  }

  if (data.type === 'CACHE_SONGS' && Array.isArray(data.songs)) {
    event.waitUntil(
      (async () => {
        const imageCache = await caches.open(IMAGE_CACHE);
        const audioCache = await caches.open(AUDIO_CACHE);
        const client = event.source;

        for (const song of data.songs) {
          // Cache thumbnail (fire-and-forget, small files)
          if (song.thumbnail) {
            const has = await imageCache.match(song.thumbnail);
            if (!has) {
              fetch(song.thumbnail, { mode: 'no-cors' })
                .then((res) => {
                  if (res) imageCache.put(song.thumbnail, res);
                })
                .catch(() => {});
            }
          }

          if (song.filename) {
            const audioUrl = `/audio/${song.filename}`;
            const hasAudio = await audioCache.match(audioUrl);

            if (hasAudio) {
              // Already cached — just tell the page
              if (client) client.postMessage({ type: 'SYNC_DONE', filename: song.filename });
              continue;
            }

            // Wait while the user is actively streaming to avoid
            // saturating the connection and causing playback stutters.
            while (syncPaused) {
              await new Promise((r) => setTimeout(r, 1000));
            }

            if (client) client.postMessage({ type: 'SYNC_START', filename: song.filename });

            try {
              const res = await fetch(audioUrl);

              if (res && res.status === 200) {
                // Read the ENTIRE body into memory first to guarantee
                // we only cache fully-downloaded files (never partials).
                const buf = await res.arrayBuffer();

                // Verify the download is complete: if the server sent
                // a Content-Length header, the buffer size must match.
                const expectedLen = parseInt(res.headers.get('content-length'), 10);
                if (expectedLen && buf.byteLength < expectedLen) {
                  console.warn(`[sw] Incomplete download for ${song.filename}: got ${buf.byteLength}/${expectedLen}`);
                  if (client) client.postMessage({ type: 'SYNC_DONE', filename: song.filename });
                  continue; // skip caching, try again next time
                }

                // Build a fresh Response from the complete buffer so
                // cache.put() never receives a half-streamed body.
                const completeResponse = new Response(buf, {
                  status: 200,
                  headers: {
                    'Content-Type': res.headers.get('Content-Type') || 'audio/mpeg',
                    'Content-Length': buf.byteLength
                  }
                });
                await audioCache.put(audioUrl, completeResponse);
              }
            } catch (e) {
              console.warn(`[sw] Failed to cache ${song.filename}:`, e);
            }

            if (client) client.postMessage({ type: 'SYNC_DONE', filename: song.filename });

            // Breathing room between downloads — give the network a
            // moment to service any in-flight playback requests.
            await new Promise((r) => setTimeout(r, 500));
          }
        }
      })()
    );
  }

  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});