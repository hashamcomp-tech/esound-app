/**
 * Runs in the eSound website before its own scripts, but only inside the app.
 *
 * The website stays as it is. This file replaces the parts of the browser it
 * uses for sound and downloads with ones that hand the work to the phone:
 *  - Audio: played by the app, so it goes on with the screen locked
 *  - navigator.mediaSession: the app's notification and lock screen controls
 *  - /api/stream-url, /audio/*: the phone finds and loads songs itself
 *  - the audio cache: songs kept as files on the phone
 *
 * It relies on these names in public/app.js: AUDIO_CACHE ('esound-audio-…'),
 * browserSaves, cacheSongsForOffline, downloadURL, refreshLibrary, fetchPlaylists,
 * loadSearchHistory, switchView, showToast, state, closeFullscreenPlayer and
 * closeMobileSidebar.
 */
(() => {
    const phone = window.esoundPhone;
    if (!phone || window !== window.top) return;

    const send = message => phone.postMessage(JSON.stringify(message));
    const realFetch = window.fetch.bind(window);

    // --- Requests to the app that have an answer ---

    let lastRequest = 0;
    const requests = new Map();

    function ask(type, details = {}) {
        lastRequest += 1;
        const id = lastRequest;
        send({ type, id, ...details });
        return new Promise(resolve => requests.set(id, resolve));
    }

    // --- Where a song's audio comes from ---

    const AUDIO_PATH = /^\/audio\/(?:live\/)?([^/]+)$/;
    const STREAM_PATH = /^\/phone\/stream\/([\w-]{11})$/;
    const preloaded = new WeakMap(); // Stand-in blob -> address of its song
    const preloadedUrls = new Map(); // blob: address -> address of its song

    // What to tell the app about an address: { file } for a song of the
    // library, { video } for one on YouTube, or null if it isn't a song
    function songAt(address) {
        const url = new URL(preloadedUrls.get(address) || address, location.href);
        if (url.origin !== location.origin) return null;
        const file = url.pathname.match(AUDIO_PATH);
        if (file) return { file: decodeURIComponent(file[1]) };
        const video = url.pathname.match(STREAM_PATH);
        return video ? { video: video[1] } : null;
    }

    const createObjectURL = URL.createObjectURL.bind(URL);
    const revokeObjectURL = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = blob => {
        const url = createObjectURL(blob);
        if (preloaded.has(blob)) preloadedUrls.set(url, preloaded.get(blob));
        return url;
    };
    URL.revokeObjectURL = url => {
        preloadedUrls.delete(url);
        revokeObjectURL(url);
    };

    // --- Sound ---

    const players = new Map(); // Number of a loaded song -> its PhoneAudio
    let lastLoad = 0;
    let lastOrder = 0;

    // Stands in for the browser's <audio>. The app plays one song at a time, so
    // a source that isn't a song (the page's silence) is only pretended to play.
    class PhoneAudio extends EventTarget {
        constructor(src) {
            super();
            this.preload = 'auto';
            this.loop = false;
            this.playbackRate = 1;
            this.paused = true;
            this._volume = 1;
            this._src = '';
            this._song = null;
            this._load = null;
            this._waiting = []; // play() calls that have no answer yet
            this._reset();
            if (src) this.src = src;
        }

        _reset() {
            this.duration = NaN;
            this.ended = false;
            this.error = null;
            this.readyState = 0;
            this._position = 0;
            this._buffered = 0;
            this._measuredAt = 0;
            this._sounding = false;
            this._loading = false; // The app hasn't been told about the new source yet
            this._order = 0;       // Number of the last order given to the app
        }

        _emit(type) {
            this.dispatchEvent(new Event(type));
        }

        // Orders are numbered, because what the app says about its player may
        // be from before the last one
        _tell(type, details) {
            if (!this._song || this._loading) return;
            lastOrder += 1;
            this._order = lastOrder;
            send({ type, order: lastOrder, load: this._load, ...details });
        }

        _answerPlay(error) {
            const waiting = this._waiting;
            this._waiting = [];
            waiting.forEach(({ resolve, reject }) => (error ? reject(error) : resolve()));
        }

        get src() {
            return this._src;
        }

        set src(address) {
            this._src = String(address);
            this.paused = true;
            this.load();
        }

        load() {
            this._tell('pause');
            this._answerPlay(new DOMException('The song was replaced', 'AbortError'));
            players.delete(this._load);
            this._load = null;
            this._reset();
            this._song = this._src ? songAt(this._src) : null;
            if (!this._song) return;
            lastLoad += 1;
            const load = lastLoad;
            this._load = load;
            players.set(load, this);
            // The page calls play() right after this, which can go along with it
            this._loading = true;
            queueMicrotask(() => {
                if (this._load !== load) return;
                this._loading = false;
                this._tell('load', { ...this._song, play: !this.paused, position: this._position });
            });
        }

        play() {
            const started = this.paused;
            this.paused = false;
            if (started) queueMicrotask(() => this._emit('play'));
            if (!this._song) {
                if (started) setTimeout(() => { if (!this.paused && !this._song) this._emit('playing'); });
                return Promise.resolve();
            }
            if (this.ended) this.currentTime = 0;
            if (this._sounding) return Promise.resolve();
            this._tell('play');
            return new Promise((resolve, reject) => this._waiting.push({ resolve, reject }));
        }

        pause() {
            if (this.paused) return;
            this._position = this.currentTime;
            this._sounding = false;
            this.paused = true;
            this._answerPlay(new DOMException('The song was paused', 'AbortError'));
            this._tell('pause');
            setTimeout(() => this._emit('pause'));
        }

        get currentTime() {
            const since = this._sounding ? (performance.now() - this._measuredAt) / 1000 : 0;
            const position = this._position + since * this.playbackRate;
            return this.duration > 0 ? Math.min(position, this.duration) : position;
        }

        set currentTime(seconds) {
            this._position = Math.max(0, Number(seconds) || 0);
            this._measuredAt = performance.now();
            this.ended = false;
            if (!this._song) return;
            this._tell('seek', { position: this._position });
            setTimeout(() => {
                this._emit('seeking');
                this._emit('seeked');
                this._emit('timeupdate');
            });
        }

        get buffered() {
            const { currentTime, _buffered: end } = this;
            return { length: end > currentTime ? 1 : 0, start: () => currentTime, end: () => end };
        }

        get volume() {
            return this._volume;
        }

        set volume(value) {
            this._volume = Math.min(1, Math.max(0, Number(value)));
            send({ type: 'volume', volume: this._volume });
        }

        // Takes over what the app says about its player
        _update(now) {
            this._buffered = now.buffered;
            if (now.duration > 0) {
                this.duration = now.duration;
                if (!this.readyState) {
                    this.readyState = 4;
                    this._emit('loadedmetadata');
                }
            }
            if (now.order < this._order || this._loading || this.error) return;

            if (now.error) {
                this._sounding = false;
                this.error = { code: 2, message: now.error };
                this._emit('error');
                return;
            }
            if (this.paused) return;
            this._position = now.position;
            this._measuredAt = performance.now();
            if (now.ended) {
                this._end();
                return;
            }
            if (!now.wanted) {
                // Unplugged headphones, or another app started to play
                this._sounding = false;
                this.paused = true;
                this._emit('pause');
                return;
            }
            const started = now.sounding && !this._sounding;
            this._sounding = now.sounding;
            if (started) {
                this._answerPlay();
                this._emit('playing');
            }
            this._emit('progress');
            if (this._sounding) this._emit('timeupdate');
        }

        _end() {
            this._sounding = false;
            if (!this.loop) {
                this.ended = true;
                this.paused = true;
                this._emit('pause');
                this._emit('ended');
                return;
            }
            // Loops like a browser does: back at the start, without an "ended".
            // The page spots that and moves on, unless it wants the song again.
            const { _load: load } = this;
            this._position = 0;
            this._emit('seeking');
            if (this._load !== load || this.paused) return;
            this._tell('seek', { position: 0 });
            this._tell('play');
        }
    }
    window.Audio = PhoneAudio;

    // --- Lock screen and notification ---

    window.MediaMetadata = class MediaMetadata {
        constructor(details = {}) {
            Object.assign(this, { title: '', artist: '', album: '', artwork: [] }, details);
        }
    };
    const actions = new Map();
    let metadata = null;
    const mediaSession = {
        playbackState: 'none',
        get metadata() { return metadata; },
        set metadata(value) {
            metadata = value;
            if (value) send({ type: 'metadata', title: value.title, artist: value.artist, artwork: value.artwork[0]?.src || null });
            else send({ type: 'clear' });
        },
        setActionHandler(action, handler) {
            if (handler) actions.set(action, handler);
            else actions.delete(action);
        },
        setPositionState() {}
    };
    Object.defineProperty(navigator, 'mediaSession', { value: mediaSession, configurable: true });

    // --- Songs kept on the phone ---

    const kept = new Set(); // File names
    let firstKept = null;
    const keptKnown = new Promise(resolve => { firstKept = resolve; });

    const fileOf = request => songAt(typeof request === 'string' ? request : request.url)?.file;
    const audioCache = {
        async keys() {
            await keptKnown;
            return [...kept].map(name => new Request(`/audio/${encodeURIComponent(name)}`));
        },
        async match(request) {
            await keptKnown;
            return kept.has(fileOf(request)) ? new Response('') : undefined;
        },
        async put() {}, // Saving the song already kept it
        async delete(request) {
            const file = fileOf(request);
            if (!kept.delete(file)) return false;
            send({ type: 'forget', file });
            return true;
        }
    };
    if (window.caches) {
        const open = caches.open.bind(caches);
        caches.open = name => (/^esound-audio-/.test(name) ? Promise.resolve(audioCache) : open(name));
    }

    // The service worker would download songs into the browser. The phone does
    // that instead, and leaves it only the covers.
    if (window.ServiceWorker) {
        const post = ServiceWorker.prototype.postMessage;
        ServiceWorker.prototype.postMessage = function (message, ...rest) {
            if (message?.type === 'CACHE_SONGS') {
                send({ type: 'keep', files: message.songs.map(song => song.filename).filter(Boolean) });
                message = { ...message, songs: message.songs.map(({ thumbnail }) => ({ thumbnail })) };
            } else if (message?.type === 'STOP_SYNC') {
                send({ type: 'keep', files: [] });
            }
            return post.call(this, message, ...rest);
        };
        // The first time the app is opened, the service worker only starts after
        // the page has listed its songs, and the page doesn't ask again by itself
        navigator.serviceWorker.addEventListener('controllerchange', () => {
            if (pageState()) cacheSongsForOffline(pageState().songs);
            rememberUser();
        });
    }

    // --- Requests the phone answers instead of the server ---

    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

    function untilAborted(promise, signal) {
        if (!signal) return promise;
        const stopped = () => signal.reason || new DOMException('Stopped', 'AbortError');
        if (signal.aborted) return Promise.reject(stopped());
        return Promise.race([promise, new Promise((_, reject) => signal.addEventListener('abort', () => reject(stopped()), { once: true }))]);
    }

    // Tells the app which YouTube video each song file is, and whether the
    // server has a copy. A song the server couldn't get is no failure here,
    // because the phone gets it by itself.
    async function passOnSongs(response) {
        let body;
        try {
            body = await response.clone().json();
        } catch {
            return response;
        }
        const songs = [...(body.songs || []), body.song].filter(song => song?.filename);
        if (!songs.length) return response;
        send({
            type: 'songs',
            songs: songs.map(song => ({ file: song.filename, video: song.youtube_id || null, ready: !song.status || song.status === 'ready' }))
        });
        const failed = songs.filter(song => song.status === 'failed' && song.youtube_id);
        if (!failed.length) return response;
        failed.forEach(song => { song.status = 'browser'; });
        return json(body, response.status);
    }

    window.fetch = async (input, options = {}) => {
        const url = new URL(typeof input === 'string' ? input : input.url || input, location.href);
        if (url.origin !== location.origin) return realFetch(input, options);
        const method = (options.method || input.method || 'GET').toUpperCase();

        if (url.pathname === '/api/stream-url') {
            const video = url.searchParams.get('url')?.match(/[?&]v=([\w-]{11})/)?.[1];
            if (video) return json({ streamUrl: `/phone/stream/${video}` });
        }

        const song = method === 'GET' && songAt(url.href);
        if (song) {
            // Saving a song for good, or getting the next one ready to play
            const saving = Boolean(options.signal) && isSave(song.file, options.signal);
            const { ok } = await untilAborted(ask(saving ? 'save' : 'prepare', song), options.signal);
            if (!ok) return json({ error: 'The phone could not load this song' }, 502);
            const response = new Response('.', { headers: { 'Content-Type': 'audio/mp4', 'Content-Length': '1' } });
            response.blob = async () => {
                const blob = new Blob(['.'], { type: 'audio/mp4' });
                preloaded.set(blob, url.href);
                return blob;
            };
            return response;
        }

        const response = await realFetch(input, options);
        if (!response.ok) return response;
        const deleted = method === 'DELETE' && url.pathname.match(/^\/api\/songs\/([^/]+)$/);
        if (deleted) forgetSong(decodeURIComponent(deleted[1]));
        if (/^\/api\/(songs|download|playlists\/[^/]+\/songs|songs\/[^/]+\/retry)$/.test(url.pathname) && !deleted) {
            const result = await passOnSongs(response);
            if (url.pathname === '/api/songs') setTimeout(signedIn);
            return result;
        }
        return response;
    };

    // `state` is a constant of app.js, so it isn't on `window`
    const pageState = () => (typeof state === 'undefined' ? null : state);

    // `browserSaves` holds the downloads app.js has asked for
    const isSave = (file, signal) => typeof browserSaves !== 'undefined' && browserSaves.get(file)?.abort?.signal === signal;

    function forgetSong(id) {
        const file = pageState()?.songs.find(song => String(song.id) === id)?.filename;
        if (!file) return;
        kept.delete(file);
        send({ type: 'forget', file });
    }

    // --- Songs from version 1 of the app, which had no account ---

    const token = () => localStorage.getItem('esound_token');
    let isSignedIn = false; // Someone's library has been shown
    let askedOldLibrary = false;
    let shared = null;

    // The page asks who is signed in when it opens, and signs out if there is no
    // answer. Asking once now lets the service worker answer that without internet.
    function rememberUser() {
        if (token()) realFetch('/api/auth/me', { headers: { Authorization: `Bearer ${token()}` } }).catch(() => {});
    }

    function signedIn() {
        if (!token()) return;
        if (!isSignedIn) rememberUser();
        isSignedIn = true;
        saveShared();
        if (askedOldLibrary) return;
        askedOldLibrary = true;
        ask('oldLibrary').then(moveOldLibrary).catch(err => console.warn('Could not move the old library yet:', err));
    }

    async function call(path, body) {
        const response = await window.fetch(path, {
            method: body ? 'POST' : 'GET',
            headers: { Authorization: `Bearer ${token()}`, ...(body && { 'Content-Type': 'application/json' }) },
            ...(body && { body: JSON.stringify(body) })
        });
        const answer = await response.json();
        if (!response.ok) throw new Error(answer.error || `Server returned ${response.status}`);
        return answer;
    }

    // Can be repeated safely: what is in the account already isn't added twice
    async function moveOldLibrary({ songs, playlists, recent }) {
        if (!songs.length && !playlists.length && !recent.length) return;
        const user = token();
        const sameUser = () => { if (token() !== user) throw new Error('Signed out'); };
        const ids = new Map(); // Video -> song of the account
        // Oldest first, so that they stay in order
        for (const song of songs) {
            sameUser();
            const { video, title, artist, duration, thumbnail } = song;
            const answer = await call('/api/download', { url: `https://www.youtube.com/watch?v=${video}`, title, artist, duration, thumbnail });
            ids.set(video, answer.song.id);
            // The server orders songs by the second they were added in
            if (!answer.alreadyExists) await new Promise(resolve => setTimeout(resolve, 1000));
        }
        const existing = playlists.length ? (await call('/api/playlists')).playlists : [];
        for (const { name, videos } of playlists) {
            sameUser();
            const playlist = existing.find(p => p.name === name) || (await call('/api/playlists', { name })).playlist;
            for (const video of videos) await call(`/api/playlists/${playlist.id}/songs`, { songId: ids.get(video) });
        }
        for (const { video, title, artist, duration, thumbnail } of recent) {
            sameUser();
            await call('/api/search-history', { videoId: video, title, artist, duration, thumbnail });
        }
        send({ type: 'oldLibraryMoved' });
        if (songs.length) showToast(`Moved ${songs.length} song${songs.length === 1 ? '' : 's'} from the old app into your library`, 'success');
        await refreshLibrary();
        await fetchPlaylists();
        loadSearchHistory();
    }

    // A link shared from the YouTube app is saved, once someone is signed in
    async function saveShared() {
        if (!shared || !isSignedIn || !token()) return;
        const url = shared;
        shared = null;
        switchView('library');
        await downloadURL(url);
    }

    // --- Messages from the app ---

    phone.onmessage = event => {
        const message = JSON.parse(event.data);
        switch (message.type) {
            case 'answer':
                requests.get(message.id)?.(message.value);
                requests.delete(message.id);
                break;
            case 'player':
                players.get(message.load)?._update(message);
                break;
            case 'action':
                actions.get(message.action)?.({ action: message.action, seekTime: message.position });
                break;
            case 'kept':
                kept.clear();
                message.files.forEach(file => kept.add(file));
                firstKept();
                break;
            case 'keeping':
                if (message.done) kept.add(message.file);
                navigator.serviceWorker?.dispatchEvent(new MessageEvent('message', {
                    data: { type: message.done ? 'SYNC_DONE' : 'SYNC_START', filename: message.file }
                }));
                break;
            case 'share':
                shared = message.url;
                saveShared();
                break;
        }
    };

    // The phone's Back button. True if there was something to go back from.
    window.esoundBack = () => {
        const visible = id => !document.getElementById(id)?.classList.contains('hidden');
        const menu = document.querySelector('.song-menu-dropdown.open');
        if (menu) menu.classList.remove('open');
        else if (!visible('app')) return false;
        else if (visible('playlist-modal')) document.getElementById('playlist-modal-close').click();
        else if (visible('fullscreen-player')) closeFullscreenPlayer();
        else if (document.getElementById('sidebar').classList.contains('open')) closeMobileSidebar();
        else if (state.currentView !== 'library' || state.currentPlaylistId) switchView('library');
        else return false;
        return true;
    };

    send({ type: 'hello' });
})();
