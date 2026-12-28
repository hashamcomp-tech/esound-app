/**
 * eSound Service Worker
 * Strategy:
 *  - App shell (html/css/js/manifest/icons): network-first, cache fallback
 *  - /api/* (GET, except the ones below): network-first, cache fallback
 *  - /api/search, /api/recommendations, /api/up-next, /api/stream-url: network-only (require live YouTube access), fallback to offline json
 *  - /api/pro, /api/settings, /api/search-history, /api/privacy, /api/analytics, /api/payments/*: network-only (an old answer would be wrong)
 *  - /api/stream/*: not handled here (live preview audio, never cached)
 *  - /audio/live/*: not handled here (songs the server is still saving; app.js keeps them)
 *  - /audio/*: cache-first, so downloaded songs play with no network at all.
 *    Nothing new is stored while "Local downloads" is off in Settings.
 *  - Cross-origin fonts & thumbnail images: cache-first, best-effort
 */

const VERSION = 'v5';
const SHELL_CACHE = `esound-shell-${VERSION}`;
const API_CACHE = `esound-api-${VERSION}`;
const AUDIO_CACHE = `esound-audio-${VERSION}`;
const IMAGE_CACHE = `esound-images-${VERSION}`;

// Holds an entry for LOCAL_DOWNLOADS_OFF while that setting is off. A service
// worker can't read localStorage. Same names as in settings.js.
const SETTINGS_CACHE = 'esound-settings';
const LOCAL_DOWNLOADS_OFF = '/settings/local-downloads-off';

const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/queue.js',
  '/app.js',
  '/pro.js',
  '/settings.js',
  '/history.js',
  '/privacy.js',
  '/analytics.js',
  '/profile.js',
  '/styles.css',
  '/manifest.json',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-512-maskable.png'
];

const ALL_CACHES = [SHELL_CACHE, API_CACHE, AUDIO_CACHE, IMAGE_CACHE, SETTINGS_CACHE];

// --- Install: precache the app shell ---
self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      // "reload" skips the browser's own cache, which may hold old files
      const requests = SHELL_ASSETS.map((url) => new Request(url, { cache: 'reload' }));
      await cache.addAll(requests).catch((err) => {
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

async function localDownloadsOn() {
  const cache = await caches.open(SETTINGS_CACHE);
  return !await cache.match(LOCAL_DOWNLOADS_OFF);
}

async function networkFirst(request, cacheName, cacheUrl = request.url) {
  const cache = await caches.open(cacheName);
  // Build a cache key without the Authorization header so token changes
  // don't fragment the cache and cause offline misses.
  const cacheKey = new Request(cacheUrl, {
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

  // A song the server is still saving: streamed directly, like a preview
  if (sameOrigin && url.pathname.startsWith('/audio/live/')) return;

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
      if (response && response.status === 200 && await localDownloadsOn()) {
        cache.put(request.url, response.clone());
      }
      return response;
    })());
    return;
  }

  // Preview audio: let the browser stream it directly, never cache it
  if (sameOrigin && url.pathname.startsWith('/api/stream/')) return;

  if (sameOrigin && url.pathname.startsWith('/api/')) {
    if (['/api/search', '/api/recommendations', '/api/up-next', '/api/stream-url', '/api/pro', '/api/settings', '/api/search-history', '/api/privacy', '/api/analytics'].includes(url.pathname) || url.pathname.startsWith('/api/payments/')) {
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

  // A page of its own, so it must not be answered with the app
  if (sameOrigin && url.pathname === '/terms.html') return;

  if (sameOrigin && (request.mode === 'navigate' || SHELL_ASSETS.includes(url.pathname))) {
    // Stored without the "?v=" that index.html adds, so that only the newest
    // version of each file is kept
    event.respondWith(
      request.mode === 'navigate'
        ? networkFirst(new Request('/index.html'), SHELL_CACHE)
        : networkFirst(request, SHELL_CACHE, url.pathname)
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

// Saving songs for offline use happens one at a time, and only while nothing is
// playing: the downloads would otherwise compete with the song being streamed.
let syncPaused = false;
let syncQueue = [];
let syncing = null;
let currentDownload = null;

function pauseSync() {
  syncPaused = true;
  if (currentDownload) currentDownload.abort();
}

// Downloads a song in full. Returns false if it has to be tried again later.
async function saveSong(audioCache, audioUrl) {
  currentDownload = new AbortController();
  try {
    const res = await fetch(audioUrl, { signal: currentDownload.signal });
    if (!res || res.status !== 200) return true;

    // Read the ENTIRE body into memory first to guarantee
    // we only cache fully-downloaded files (never partials).
    const buf = await res.arrayBuffer();

    // Verify the download is complete: if the server sent
    // a Content-Length header, the buffer size must match.
    const expectedLen = parseInt(res.headers.get('content-length'), 10);
    if (expectedLen && buf.byteLength < expectedLen) {
      console.warn(`[sw] Incomplete download for ${audioUrl}: got ${buf.byteLength}/${expectedLen}`);
      return true;
    }

    // Build a fresh Response from the complete buffer so
    // cache.put() never receives a half-streamed body.
    await audioCache.put(audioUrl, new Response(buf, {
      status: 200,
      headers: {
        'Content-Type': res.headers.get('Content-Type') || 'audio/mpeg',
        'Content-Length': buf.byteLength
      }
    }));
  } catch (e) {
    if (syncPaused) return false; // Stopped because a song started playing
    console.warn(`[sw] Failed to cache ${audioUrl}:`, e);
  } finally {
    currentDownload = null;
  }
  return true;
}

async function syncSongs(client) {
  const imageCache = await caches.open(IMAGE_CACHE);
  const audioCache = await caches.open(AUDIO_CACHE);

  while (syncQueue.length > 0) {
    const song = syncQueue[0];

    if (song.filename) {
      const audioUrl = `/audio/${song.filename}`;
      const notify = (type) => { if (client) client.postMessage({ type, filename: song.filename }); };

      if (!await audioCache.match(audioUrl)) {
        while (syncPaused) {
          await new Promise((r) => setTimeout(r, 1000));
        }
        // The list may have been replaced during the wait
        if (syncQueue[0] !== song) continue;

        notify('SYNC_START');
        const done = await saveSong(audioCache, audioUrl);
        // Try again, or move on if the list was replaced or emptied meanwhile
        if (!done || syncQueue[0] !== song) continue;

        // Breathing room between downloads
        await new Promise((r) => setTimeout(r, 500));
      }
      notify('SYNC_DONE');
    }

    // Cache thumbnail (fire-and-forget, small files)
    if (song.thumbnail && !await imageCache.match(song.thumbnail)) {
      fetch(song.thumbnail, { mode: 'no-cors' })
        .then((res) => {
          if (res) imageCache.put(song.thumbnail, res);
        })
        .catch(() => {});
    }

    if (syncQueue[0] === song) syncQueue.shift();
  }
}

self.addEventListener('message', (event) => {
  const data = event.data || {};

  if (data.type === 'PAUSE_SYNC') pauseSync();

  if (data.type === 'RESUME_SYNC') {
    syncPaused = false;
  }

  // Local downloads were turned off
  if (data.type === 'STOP_SYNC') {
    syncQueue = [];
    if (currentDownload) currentDownload.abort();
  }

  if (data.type === 'CACHE_SONGS' && Array.isArray(data.songs)) {
    // The browser may have restarted this worker, which forgets the pause
    if (data.playing) pauseSync();
    // A newer list replaces the old one instead of downloading beside it
    syncQueue = [...data.songs];
    if (!syncing) syncing = syncSongs(event.source).finally(() => { syncing = null; });
    event.waitUntil(syncing);
  }

  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});