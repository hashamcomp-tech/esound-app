/**
 * Runs in the eSound website before its own scripts, but only inside the app.
 *
 * The website stays as it is. The app has its own player and queue, and this
 * file puts them in place of the website's: it passes on what is tapped, and
 * shows what the app is playing. Saved songs are files on the phone instead of
 * entries in the browser's cache.
 *
 * It relies on these names in public/app.js:
 *  - replaced: playFrom, playNext, playPrev, togglePlay, resumePlayback, seekTo,
 *    and state.queue's sync, remove and setShuffle
 *  - used: state, DOM, browserSaves, trackDuration, formatTime, toPreviewSong,
 *    updateProgress, updatePlayerUI, updatePlayButtonUI, showPlayerBar,
 *    updateLibraryPlayingState, cacheSongsForOffline, downloadURL,
 *    refreshLibrary, fetchPlaylists, switchView, showToast,
 *    closeFullscreenPlayer, closeMobileSidebar, AUDIO_CACHE ('esound-audio-…')
 *  - in history.js: recordSearchPlay, loadSearchHistory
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

    // --- Playing ---

    // What the page knows as its <audio>. The app plays the sound, so this only
    // tells how far the song is, and passes on orders.
    class PhoneAudio extends EventTarget {
        constructor() {
            super();
            this.src = '';
            this.paused = true;
            this.playbackRate = 1;
            this.duration = NaN;
            this._volume = 1;
            this._position = 0;
            this._measuredAt = 0;
            this._sounding = false;
            this._buffered = 0;
        }

        play() {
            send({ type: 'resume' });
            return Promise.resolve();
        }

        pause() {
            send({ type: 'pause' });
        }

        load() {}

        get currentTime() {
            const since = this._sounding ? (performance.now() - this._measuredAt) / 1000 : 0;
            const position = this._position + since;
            return this.duration > 0 ? Math.min(position, this.duration) : position;
        }

        set currentTime(seconds) {
            this._position = Math.max(0, Number(seconds) || 0);
            this._measuredAt = performance.now();
            send({ type: 'seek', position: this._position });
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

        show(now) {
            this.paused = !now.playing;
            this.duration = now.duration || now.track?.duration || NaN;
            this._position = now.position;
            this._measuredAt = performance.now();
            this._sounding = now.sounding;
            this._buffered = now.buffered;
        }
    }
    window.Audio = PhoneAudio;

    // `state` is a constant of app.js, so it isn't on `window`
    const pageState = () => (typeof state === 'undefined' ? null : state);

    const toTrack = song => ({
        id: String(song.id),
        title: song.title,
        artist: song.artist,
        duration: song.duration || 0,
        thumbnail: song.thumbnail,
        file: song.filename,
        video: song.videoId || song.youtube_id
    });

    let played = new Map(); // Id -> the page's own object for each song of the queue
    let counted = null;     // The last song told to the "played from search" list
    let isReady = false;    // The player below has been put in place
    let lastPlayer = null;

    function usePhonePlayer() {
        window.playFrom = (source, songs, index) => {
            if (index < 0 || index >= songs.length) return;
            played = new Map(songs.map(song => [String(song.id), song]));
            counted = null;
            send({ type: 'play', source: String(source), index, tracks: songs.map(toTrack) });
        };
        window.playNext = () => send({ type: 'next' });
        window.playPrev = () => send({ type: 'previous' });
        window.resumePlayback = () => send({ type: 'resume' });
        window.togglePlay = () => {
            if (state.currentSong) send({ type: state.isPlaying ? 'pause' : 'resume' });
            else if (state.songs.length) playFrom('library', state.songs, 0);
        };
        window.seekTo = position => {
            state.audio.currentTime = position;
            updateProgress();
        };
        state.queue.sync = (source, songs) => {
            songs.forEach(song => { if (played.has(String(song.id))) played.set(String(song.id), song); });
            send({ type: 'sync', source: String(source), tracks: songs.map(toTrack) });
        };
        state.queue.remove = id => send({ type: 'unqueue', track: String(id) });
        state.queue.setShuffle = on => {
            state.queue.shuffled = on;
            send({ type: 'shuffle', on });
        };
        isReady = true;
        if (lastPlayer) showPlayer(lastPlayer);
    }
    // Before app.js connects its buttons, which it does at the same moment
    document.addEventListener('DOMContentLoaded', usePhonePlayer);

    // The page's object for a song, or one like it for songs the app added
    function pageSong(track) {
        const id = track.id;
        if (!played.has(id)) {
            const own = state.songs.find(song => String(song.id) === id);
            const { title, artist, thumbnail, duration, video, file } = track;
            played.set(id, own || (id.startsWith('youtube:')
                ? toPreviewSong({ id: video, title, channel: artist, thumbnail, durationSeconds: duration })
                : { id, title, artist, thumbnail, duration, filename: file, youtube_id: video }));
        }
        return played.get(id);
    }

    function showPlayer(now) {
        lastPlayer = now;
        if (!isReady) return;
        state.audio.show(now);
        state.trackLoaded = Boolean(now.duration);
        const song = now.track ? pageSong(now.track) : null;
        const changed = song !== state.currentSong || now.playing !== state.isPlaying;
        state.currentSong = song;
        state.isPlaying = Boolean(song) && now.playing;
        if (state.queue.shuffled !== now.shuffled) {
            state.queue.shuffled = now.shuffled;
            for (const { btnShuffle, btnMode } of [DOM.player, DOM.fsPlayer]) {
                btnShuffle.classList.toggle('active', now.shuffled);
                btnMode.classList.toggle('active', !now.shuffled);
            }
        }
        if (!song) return;
        if (changed) {
            updatePlayerUI();
            updatePlayButtonUI();
            updateLibraryPlayingState();
            showPlayerBar();
        }
        const total = formatTime(trackDuration());
        DOM.player.timeTotal.textContent = total;
        DOM.fsPlayer.timeTotal.textContent = total;
        updateProgress();
        if (now.sounding && counted !== song) {
            counted = song;
            recordSearchPlay(song);
        }
    }

    function showProblem({ title, reason, skipped }) {
        showToast(`Could not play ${title}${skipped ? ', skipping' : ''}: ${reason}`, 'error');
    }

    // --- Songs kept on the phone ---

    const kept = new Set(); // File names
    let firstKept = null;
    const keptKnown = new Promise(resolve => { firstKept = resolve; });

    const fileOf = request => {
        const url = new URL(typeof request === 'string' ? request : request.url, location.href);
        const name = url.origin === location.origin && url.pathname.match(/^\/audio\/(?:live\/)?([^/]+)$/)?.[1];
        return name ? decodeURIComponent(name) : null;
    };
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

    // Songs on screen are looked up before one is tapped. Only the first ones,
    // because YouTube distrusts phones that ask for a lot.
    const LOOK_AHEAD = 6;
    async function prepareSongs(response) {
        try {
            const { results, groups } = await response.clone().json();
            const items = results || groups.flatMap(group => group.items);
            const videos = items.slice(0, LOOK_AHEAD).map(item => item.id).filter(Boolean);
            if (videos.length) send({ type: 'soon', videos });
        } catch { /* The page itself tells when an answer is no good */ }
    }

    window.fetch = async (input, options = {}) => {
        const url = new URL(typeof input === 'string' ? input : input.url || input, location.href);
        if (url.origin !== location.origin) return realFetch(input, options);
        const method = (options.method || input.method || 'GET').toUpperCase();

        // app.js downloads a new song itself, to put it in the audio cache
        const file = method === 'GET' && url.pathname.startsWith('/audio/live/') && fileOf(url.href);
        if (file) {
            const { ok } = await untilAborted(ask('save', { file }), options.signal);
            if (!ok) return json({ error: 'The phone could not load this song' }, 502);
            return new Response('.', { headers: { 'Content-Type': 'audio/mp4', 'Content-Length': '1' } });
        }

        const response = await realFetch(input, options);
        if (!response.ok) return response;
        if (/^\/api\/(search|recommendations)$/.test(url.pathname)) prepareSongs(response);
        const deleted = method === 'DELETE' && url.pathname.match(/^\/api\/songs\/([^/]+)$/);
        if (deleted) forgetSong(decodeURIComponent(deleted[1]));
        if (/^\/api\/(songs|download|playlists\/[^/]+\/songs|songs\/[^/]+\/retry)$/.test(url.pathname) && !deleted) {
            const result = await passOnSongs(response);
            if (url.pathname === '/api/songs') setTimeout(signedIn);
            return result;
        }
        return response;
    };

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
                showPlayer(message);
                break;
            case 'problem':
                if (isReady) showProblem(message);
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
