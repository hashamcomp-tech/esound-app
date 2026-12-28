/**
 * eSound - Frontend Application Logic
 */

// SVG Icons (Reused in JS)
const icons = {
    play: `<svg class="play-icon" viewBox='0 0 24 24' fill='currentColor'><path d='M8 5v14l11-7z'/></svg>`,
    pause: `<svg class="pause-icon" viewBox='0 0 24 24' fill='currentColor'><path d='M6 4h4v16H6zM14 4h4v16h-4z'/></svg>`,
    musicNote: `<svg viewBox='0 0 24 24' fill='none' stroke='currentColor' stroke-width='2'><path d='M9 18V5l12-2v13'/><circle cx='6' cy='18' r='3'/><circle cx='18' cy='16' r='3'/></svg>`,
    trash: `<svg viewBox='0 0 24 24' fill='none' stroke='currentColor' stroke-width='2'><polyline points='3 6 5 6 21 6'/><path d='M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a2 2 0 012-2h4a2 2 0 012 2v2'/></svg>`
};

// ─── IndexedDB Offline Support ────────────────────────────────────────────────
const idb = {
    dbPromise: null,
    init() {
        if (!this.dbPromise) {
            this.dbPromise = new Promise((resolve, reject) => {
                const req = indexedDB.open('esound-offline', 1);
                req.onupgradeneeded = (e) => {
                    const db = e.target.result;
                    if (!db.objectStoreNames.contains('library')) db.createObjectStore('library', { keyPath: 'id' });
                    if (!db.objectStoreNames.contains('playlists')) db.createObjectStore('playlists', { keyPath: 'id' });
                    if (!db.objectStoreNames.contains('playlist_songs')) {
                        const store = db.createObjectStore('playlist_songs', { keyPath: ['playlist_id', 'song_id'] });
                        store.createIndex('playlist_id', 'playlist_id', { unique: false });
                    }
                    if (!db.objectStoreNames.contains('user')) db.createObjectStore('user', { keyPath: 'id' });
                };
                req.onsuccess = (e) => resolve(e.target.result);
                req.onerror = (e) => reject(e.target.error);
            });
        }
        return this.dbPromise;
    },
    async _exec(storeName, mode, callback) {
        const db = await this.init();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(storeName, mode);
            const store = tx.objectStore(storeName);
            const req = callback(store);
            tx.oncomplete = () => resolve(req.result);
            tx.onerror = () => reject(tx.error);
        });
    },
    async saveLibrary(songs) {
        const db = await this.init();
        return new Promise((resolve, reject) => {
            const tx = db.transaction('library', 'readwrite');
            const store = tx.objectStore('library');
            store.clear();
            songs.forEach(song => store.put(song));
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
        });
    },
    getLibrary() { return this._exec('library', 'readonly', store => store.getAll()); },
    async savePlaylists(playlists) {
        const db = await this.init();
        return new Promise((resolve, reject) => {
            const tx = db.transaction('playlists', 'readwrite');
            const store = tx.objectStore('playlists');
            store.clear();
            playlists.forEach(p => store.put(p));
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
        });
    },
    getPlaylists() { return this._exec('playlists', 'readonly', store => store.getAll()); },
    async savePlaylistSongs(playlistId, songs) {
        const db = await this.init();
        return new Promise((resolve, reject) => {
            const tx = db.transaction('playlist_songs', 'readwrite');
            const store = tx.objectStore('playlist_songs');
            const index = store.index('playlist_id');
            // First, collect all keys for this playlist
            const keysReq = index.getAllKeys(IDBKeyRange.only(playlistId));
            keysReq.onsuccess = () => {
                // Delete each existing entry for this playlist
                (keysReq.result || []).forEach(key => store.delete(key));
                // Then insert the new songs
                songs.forEach(s => store.put({ ...s, playlist_id: playlistId, song_id: s.id }));
            };
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
        });
    },
    getPlaylistSongs(playlistId) {
        return this._exec('playlist_songs', 'readonly', store => {
            const index = store.index('playlist_id');
            return index.getAll(IDBKeyRange.only(playlistId));
        });
    },
    async saveUser(user) {
        const db = await this.init();
        return new Promise((resolve, reject) => {
            const tx = db.transaction('user', 'readwrite');
            const store = tx.objectStore('user');
            store.clear();
            store.put(user);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
        });
    },
    async getUser() { 
        const users = await this._exec('user', 'readonly', store => store.getAll()); 
        return users[0] || null;
    }
};

// ─── Auth ─────────────────────────────────────────────────────────────────────

const auth = {
    token: localStorage.getItem('esound_token'),
    user: null
};

// Attach auth header to all protected requests
async function authFetch(url, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (auth.token) headers['Authorization'] = `Bearer ${auth.token}`;
    const res = await fetch(url, { ...options, headers });
    if (res.status === 401) {
        // Token expired or invalid — log out
        logout();
        return null;
    }
    return res;
}

function logout() {
    auth.token = null;
    auth.user = null;
    localStorage.removeItem('esound_token');
    document.getElementById('app').classList.add('hidden');
    document.getElementById('auth-screen').classList.remove('hidden');
    document.getElementById('login-username').value = '';
    document.getElementById('login-password').value = '';
    DOM.forYou.groups.innerHTML = '';
    state.forYou.userId = null;
    clearPro();
    clearSettings();
    clearSearchHistory();
    clearPrivacy();
}

function showApp(user) {
    auth.user = user;
    document.getElementById('auth-screen').classList.add('hidden');
    document.getElementById('app').classList.remove('hidden');
    // Update sidebar user display
    document.getElementById('user-name').textContent = user.username;
    document.getElementById('user-avatar').textContent = user.username[0];
    refreshForYouIfStale();
    loadPro();
    loadSearchHistory();
    loadPrivacy();
}

async function checkAuth() {
    if (!auth.token) return false;
    try {
        const res = await fetch('/api/auth/me', {
            headers: { 'Authorization': `Bearer ${auth.token}` }
        });
        if (!res.ok) { auth.token = null; localStorage.removeItem('esound_token'); return false; }
        const user = await res.json();
        await idb.saveUser(user);
        showApp(user);
        return true;
    } catch (e) {
        const cachedUser = await idb.getUser();
        if (cachedUser && auth.token) {
            showApp(cachedUser);
            return true;
        }
        return false;
    }
}

// Application State
const state = {
    songs: [],             // The library as listed on screen
    queue: new PlayQueue(), // What is playing and what comes next (queue.js)
    currentSong: null,
    playToRecord: null,    // The current song until its first sound, for analytics.js
    isPlaying: false,
    currentSort: 'recent',
    currentView: 'library',
    searchQuery: '',
    searchSource: 'ytmusic',
    volume: 0.8,
    audio: new Audio(),
    lastPosition: 0,       // Last known playback position, used to spot the end of a track
    trackLoaded: false,    // Whether the current source has started loading successfully
    nextTrack: null,       // The upcoming song, prepared ahead: { id, src, blobUrl, abort }
    preloadRetryAt: 0,     // When to try preparing it again after a failure
    preparingNext: false,
    extendRetryAt: 0,      // When to ask for more recommendations after getting none
    loading: false,        // Playing silence while a YouTube song is being looked up
    failedInARow: 0,       // YouTube songs skipped since one last played
    searchResults: [],     // Discover results, played if there is no recommendation
    searchOpen: false,     // Whether Discover shows a search rather than the songs played before
    currentBlobUrl: null,
    retry: { attempts: 0, position: 0, failedAt: 0, timer: null },
    playerVisible: false,
    forYou: { userId: null, loadedAt: 0, loading: false },
    // Playlists
    playlists: [],
    currentPlaylistId: null
};

// DOM Elements
const DOM = {
    views: {
        library: document.getElementById('view-library'),
        foryou: document.getElementById('view-foryou'),
        search: document.getElementById('view-search'),
        download: document.getElementById('view-download'),
        pro: document.getElementById('view-pro'),
        settings: document.getElementById('view-settings'),
        analytics: document.getElementById('view-analytics')
    },
    nav: {
        btns: document.querySelectorAll('.nav-btn'),
        sidebar: document.getElementById('sidebar'),
        overlay: document.getElementById('sidebar-overlay'),
        menuBtn: document.getElementById('menu-btn'),
        closeBtn: document.getElementById('close-sidebar')
    },
    library: {
        songList: document.getElementById('song-list'),
        search: document.getElementById('library-search'),
        sortBtns: document.querySelectorAll('#view-library .sort-btn'),
        count: document.getElementById('song-count'),
        loading: document.getElementById('library-loading')
    },
    search: {
        input: document.getElementById('yt-search'),
        sourceBtns: document.querySelectorAll('#source-controls .sort-btn'),
        btn: document.getElementById('yt-search-btn'),
        results: document.getElementById('search-results'),
        loading: document.getElementById('search-loading')
    },
    forYou: {
        form: document.getElementById('add-track-form'),
        input: document.getElementById('add-track-input'),
        addBtn: document.getElementById('add-track-btn'),
        refreshBtn: document.getElementById('foryou-refresh'),
        groups: document.getElementById('foryou-groups'),
        loading: document.getElementById('foryou-loading')
    },
    download: {
        input: document.getElementById('url-input'),
        btn: document.getElementById('download-btn'),
        status: document.getElementById('download-status'),
        recent: document.getElementById('recent-downloads')
    },
    player: {
        bar: document.getElementById('player-bar'),
        title: document.getElementById('player-title'),
        artist: document.getElementById('player-artist'),
        thumb: document.getElementById('player-thumb'),
        thumbFallback: document.getElementById('player-thumb-fallback'),
        thumbWrapper: document.querySelector('.player-thumb-wrapper'),
        songText: document.querySelector('.player-song-text'),
        btnPlay: document.getElementById('btn-play'),
        btnPrev: document.getElementById('btn-prev'),
        btnNext: document.getElementById('btn-next'),
        btnShuffle: document.getElementById('btn-shuffle'),
        btnMode: document.getElementById('btn-mode'),
        btnVolume: document.getElementById('btn-volume'),
        volumeSlider: document.getElementById('volume-slider'),
        timeCurrent: document.getElementById('time-current'),
        timeTotal: document.getElementById('time-total'),
        progressContainer: document.getElementById('progress-container'),
        progressBar: document.getElementById('progress-bar')
    },
    fsPlayer: {
        overlay: document.getElementById('fullscreen-player'),
        backdrop: document.getElementById('fs-backdrop'),
        collapseBtn: document.getElementById('fs-collapse-btn'),
        title: document.getElementById('fs-player-title'),
        artist: document.getElementById('fs-player-artist'),
        thumb: document.getElementById('fs-player-thumb'),
        thumbFallback: document.getElementById('fs-player-thumb-fallback'),
        btnPlay: document.getElementById('fs-btn-play'),
        btnPrev: document.getElementById('fs-btn-prev'),
        btnNext: document.getElementById('fs-btn-next'),
        btnShuffle: document.getElementById('fs-btn-shuffle'),
        btnMode: document.getElementById('fs-btn-mode'),
        timeCurrent: document.getElementById('fs-time-current'),
        timeTotal: document.getElementById('fs-time-total'),
        progressContainer: document.getElementById('fs-progress-container'),
        progressBar: document.getElementById('fs-progress-bar'),
        btnVolume: document.getElementById('fs-btn-volume'),
        volumeSlider: document.getElementById('fs-volume-slider')
    },
    toastContainer: document.getElementById('toast-container'),
    authScreen: document.getElementById('auth-screen'),
    logoutBtn: document.getElementById('logout-btn')
};

// --- Initialization ---
async function init() {
    setupNetworkIndicator();
    setupSyncListener();
    setupEventListeners();
    setupAuthListeners();
    setupMediaSessionHandlers();

    const isAuthed = await checkAuth();
    if (isAuthed) {
        fetchLibrary();
        fetchPlaylists();
    }

    // Set initial volume visually
    updateVolumeSliderCSS(state.volume * 100);
}

function setupSyncListener() {
    if ('serviceWorker' in navigator) {
        navigator.serviceWorker.addEventListener('message', (event) => {
            const data = event.data || {};
            if (data.type === 'SYNC_START') {
                showSyncing(data.filename);
            } else if (data.type === 'SYNC_DONE') {
                document.querySelectorAll(`.offline-sync-indicator[data-filename="${data.filename}"]`).forEach(el => {
                    el.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="width:14px; height:14px; color:var(--success);" title="Available Offline"><polyline points="20 6 9 17 4 12"/></svg>`;
                });
            }
        });
    }
}

function showSyncing(filename) {
    document.querySelectorAll(`.offline-sync-indicator[data-filename="${filename}"]`).forEach(el => {
        el.innerHTML = `<div class="spinner" style="width: 12px; height: 12px; border-width: 2px;" title="Downloading for offline playback..."></div>`;
    });
}

async function updateSyncIndicators() {
    if (!('caches' in window)) return;
    try {
        const cache = await caches.open(AUDIO_CACHE);
        const elements = document.querySelectorAll('.offline-sync-indicator');
        for (const el of elements) {
            const filename = el.dataset.filename;
            if (!filename) continue;
            if (browserSaves.has(filename)) {
                showSyncing(filename);
                continue;
            }
            const has = await cache.match(`/audio/${filename}`);
            if (has) {
                el.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="width:14px; height:14px; color:var(--success);" title="Available Offline"><polyline points="20 6 9 17 4 12"/></svg>`;
            }
        }
    } catch (e) {
        console.warn('Could not check audio cache', e);
    }
}

function setupNetworkIndicator() {
    window.addEventListener('online', () => {
        showToast('Back online', 'success');
        if (auth.token) {
            fetchLibrary();
            fetchPlaylists();
        }
    });

    window.addEventListener('offline', () => {
        showToast('You are offline', 'error');
    });
}

// --- Event Listeners ---
function setupAuthListeners() {
    const loginForm   = document.getElementById('login-form');
    const signupForm  = document.getElementById('signup-form');
    const tabLogin    = document.getElementById('tab-login');
    const tabSignup   = document.getElementById('tab-signup');
    const logoutBtn   = document.getElementById('logout-btn');

    // Tab switching
    tabLogin.addEventListener('click', () => {
        tabLogin.classList.add('active');
        tabSignup.classList.remove('active');
        loginForm.classList.remove('hidden');
        signupForm.classList.add('hidden');
        document.getElementById('login-error').textContent = '';
    });
    tabSignup.addEventListener('click', () => {
        tabSignup.classList.add('active');
        tabLogin.classList.remove('active');
        signupForm.classList.remove('hidden');
        loginForm.classList.add('hidden');
        document.getElementById('signup-error').textContent = '';
    });

    // Login
    loginForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = document.getElementById('login-btn');
        const errEl = document.getElementById('login-error');
        const username = document.getElementById('login-username').value.trim();
        const password = document.getElementById('login-password').value;
        btn.disabled = true;
        btn.textContent = 'Signing in...';
        errEl.textContent = '';
        try {
            const res = await fetch('/api/auth/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ username, password })
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Login failed');
            auth.token = data.token;
            localStorage.setItem('esound_token', data.token);
            showApp(data.user);
            fetchLibrary();
        } catch (err) {
            errEl.textContent = err.message;
        } finally {
            btn.disabled = false;
            btn.textContent = 'Sign In';
        }
    });

    // Sign up
    signupForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = document.getElementById('signup-btn');
        const errEl = document.getElementById('signup-error');
        const username = document.getElementById('signup-username').value.trim();
        const email    = document.getElementById('signup-email').value.trim();
        const password = document.getElementById('signup-password').value;
        btn.disabled = true;
        btn.textContent = 'Creating account...';
        errEl.textContent = '';
        try {
            const res = await fetch('/api/auth/signup', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ username, email, password, acceptTerms: document.getElementById('signup-terms').checked })
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Signup failed');
            auth.token = data.token;
            localStorage.setItem('esound_token', data.token);
            showApp(data.user);
            fetchLibrary();
        } catch (err) {
            errEl.textContent = err.message;
        } finally {
            btn.disabled = false;
            btn.textContent = 'Create Account';
        }
    });

    // Logout
    logoutBtn.addEventListener('click', () => {
        if (confirm('Sign out of eSound?')) logout();
    });
}

function setupEventListeners() {
    // Navigation
    DOM.nav.btns.forEach(btn => {
        btn.addEventListener('click', (e) => {
            const viewName = e.currentTarget.dataset.view;
            switchView(viewName);
            closeMobileSidebar();
        });
    });

    // Mobile Sidebar
    DOM.nav.menuBtn.addEventListener('click', openMobileSidebar);
    DOM.nav.closeBtn.addEventListener('click', closeMobileSidebar);
    DOM.nav.overlay.addEventListener('click', closeMobileSidebar);

    // Library Controls
    DOM.library.sortBtns.forEach(btn => {
        btn.addEventListener('click', (e) => {
            DOM.library.sortBtns.forEach(b => b.classList.remove('active'));
            e.currentTarget.classList.add('active');
            state.currentSort = e.currentTarget.dataset.sort;
            fetchLibrary();
        });
    });

    // Discover Source Controls
    DOM.search.sourceBtns.forEach(btn => {
        btn.addEventListener('click', (e) => {
            DOM.search.sourceBtns.forEach(b => b.classList.remove('active'));
            e.currentTarget.classList.add('active');
            state.searchSource = e.currentTarget.dataset.source;
            // Re-run the search against the new source if there's an active query
            if (DOM.search.input.value.trim()) {
                performYTSearch();
            }
        });
    });

    let debounceTimeout;
    DOM.library.search.addEventListener('input', (e) => {
        clearTimeout(debounceTimeout);
        debounceTimeout = setTimeout(() => {
            state.searchQuery = e.target.value.trim();
            fetchLibrary();
        }, 300);
    });

    // YouTube Search
    DOM.search.btn.addEventListener('click', performYTSearch);
    DOM.search.input.addEventListener('keypress', (e) => {
        if (e.key === 'Enter') performYTSearch();
    });

    // For You
    DOM.forYou.form.addEventListener('submit', addTrack);
    DOM.forYou.refreshBtn.addEventListener('click', () => fetchRecommendations({ refresh: true }));
    setInterval(refreshForYouIfStale, 60 * 1000);
    document.addEventListener('visibilitychange', refreshForYouIfStale);

    // Download URL
    DOM.download.btn.addEventListener('click', performDownload);
    DOM.download.input.addEventListener('keypress', (e) => {
        if (e.key === 'Enter') performDownload();
    });

    // Player Controls
    DOM.player.btnPlay.addEventListener('click', togglePlay);
    DOM.player.btnPrev.addEventListener('click', playPrev);
    DOM.player.btnNext.addEventListener('click', playNext);
    
    DOM.player.btnShuffle.addEventListener('click', toggleShuffle);
    DOM.player.btnMode.addEventListener('click', () => {
        if (state.queue.shuffled) {
            toggleShuffle();
        } else {
            showToast('Sequential mode active. Toggle shuffle with the shuffle button.', 'info');
        }
    });

    // Fullscreen Player Controls (mirror the mini player's controls)
    DOM.fsPlayer.btnPlay.addEventListener('click', togglePlay);
    DOM.fsPlayer.btnPrev.addEventListener('click', playPrev);
    DOM.fsPlayer.btnNext.addEventListener('click', playNext);
    DOM.fsPlayer.btnShuffle.addEventListener('click', toggleShuffle);
    DOM.fsPlayer.btnMode.addEventListener('click', () => {
        if (state.queue.shuffled) {
            toggleShuffle();
        } else {
            showToast('Sequential mode active. Toggle shuffle with the shuffle button.', 'info');
        }
    });

    // Expand to fullscreen player when the cover art or title/artist is clicked
    DOM.player.thumbWrapper.addEventListener('click', openFullscreenPlayer);
    DOM.player.songText.addEventListener('click', openFullscreenPlayer);

    // Collapse the fullscreen player
    DOM.fsPlayer.collapseBtn.addEventListener('click', closeFullscreenPlayer);
    DOM.fsPlayer.backdrop.addEventListener('click', closeFullscreenPlayer);

    // Audio Events
    // iPhones close a web app's audio session when a track plays to its natural
    // end, and a locked phone won't let it reopen, so the next song never starts
    // (https://bugs.webkit.org/show_bug.cgi?id=261858). Looping means a track
    // never "ends": it jumps back to the start, which checkForTrackEnd() spots.
    state.audio.loop = true;
    state.audio.preload = 'auto';
    if ('audioSession' in navigator) {
        try { navigator.audioSession.type = 'playback'; } catch (e) {}
    }

    // Events from the silence that plays while a song is looked up don't count
    const onAudio = (type, handler) => state.audio.addEventListener(type, () => {
        if (!state.loading) handler();
    });

    onAudio('seeking', checkForTrackEnd);
    onAudio('timeupdate', () => {
        if (checkForTrackEnd()) return;
        if (state.audio.currentTime > state.retry.failedAt + 5) {
            state.retry.attempts = 0; // Playing properly again
        }
        state.lastPosition = state.audio.currentTime;
        if (state.isPlaying && trackDuration() - state.audio.currentTime < 5) holdLockScreen();
        else releaseLockScreen();
        preloadWhenBuffered();
        updateProgress();
    });
    onAudio('loadedmetadata', () => {
        state.trackLoaded = true;
        // A clip this short is over before a jump back to the start is visible
        state.audio.loop = state.audio.duration > 3;
        if (state.retry.position > 0) {
            seekTo(state.retry.position);
            state.retry.position = 0;
        }
        const total = formatTime(trackDuration());
        DOM.player.timeTotal.textContent = total;
        DOM.fsPlayer.timeTotal.textContent = total;
        updatePositionState();
    });
    onAudio('progress', preloadWhenBuffered);
    // Only reached if the browser ignores `loop`, e.g. for unknown durations
    onAudio('ended', onTrackEnd);
    // The phone can pause and resume audio by itself (calls, other apps,
    // unplugged headphones), so follow the element rather than our own buttons.
    onAudio('playing', onPlaying);
    onAudio('pause', () => {
        if (state.audio.paused && state.isPlaying && !state.audio.ended) setPaused();
    });
    onAudio('error', onAudioError);

    window.addEventListener('online', retryNow);
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) preloadWhenBuffered();
        else retryNow();
    });

    // Progress Bar (mini + fullscreen)
    DOM.player.progressContainer.addEventListener('click', seekFromEvent);
    DOM.fsPlayer.progressContainer.addEventListener('click', seekFromEvent);

    // Volume (mini + fullscreen)
    DOM.player.volumeSlider.addEventListener('input', (e) => setVolume(e.target.value));
    DOM.player.btnVolume.addEventListener('click', toggleMute);
    DOM.fsPlayer.volumeSlider.addEventListener('input', (e) => setVolume(e.target.value));
    DOM.fsPlayer.btnVolume.addEventListener('click', toggleMute);

    // Keyboard Shortcuts
    document.addEventListener('keydown', (e) => {
        // Don't trigger if user is typing in an input
        if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;

        if (e.code === 'Space') {
            e.preventDefault();
            togglePlay();
        } else if (e.code === 'ArrowLeft') {
            seekTo(Math.max(0, state.audio.currentTime - 5));
        } else if (e.code === 'ArrowRight') {
            if (state.audio.currentTime < trackDuration() - 5) seekTo(state.audio.currentTime + 5);
        } else if (e.code === 'Escape') {
            closeFullscreenPlayer();
        }
    });
}

function seekFromEvent(e) {
    if (!trackDuration()) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const pos = (e.clientX - rect.left) / rect.width;
    seekTo(pos * trackDuration());
}

function setVolume(val) {
    state.volume = val / 100;
    state.audio.volume = state.volume;
    DOM.player.volumeSlider.value = val;
    DOM.fsPlayer.volumeSlider.value = val;
    updateVolumeSliderCSS(val);
}

function toggleMute() {
    if (state.audio.volume > 0) {
        state.audio.volume = 0;
        DOM.player.volumeSlider.value = 0;
        DOM.fsPlayer.volumeSlider.value = 0;
        updateVolumeSliderCSS(0);
    } else {
        state.audio.volume = state.volume || 0.8;
        DOM.player.volumeSlider.value = state.volume * 100;
        DOM.fsPlayer.volumeSlider.value = state.volume * 100;
        updateVolumeSliderCSS(state.volume * 100);
    }
}

// --- Fullscreen Player ---
function openFullscreenPlayer() {
    if (!state.currentSong) return; // nothing to show yet
    DOM.fsPlayer.overlay.classList.remove('hidden');
    document.body.style.overflow = 'hidden';
}

function closeFullscreenPlayer() {
    DOM.fsPlayer.overlay.classList.add('hidden');
    document.body.style.overflow = '';
}

// --- Navigation ---
function switchView(viewName) {
    state.currentView = viewName;
    
    // Update nav buttons
    DOM.nav.btns.forEach(btn => {
        if (btn.dataset.view === viewName) {
            btn.classList.add('active');
        } else {
            btn.classList.remove('active');
        }
    });

    // Update views, including an open playlist, which isn't in DOM.views
    document.querySelectorAll('.view').forEach(view => {
        view.classList.toggle('hidden-view', view !== DOM.views[viewName]);
    });
    if (state.currentPlaylistId) {
        state.currentPlaylistId = null;
        renderSidebarPlaylists();
    }

    refreshForYouIfStale();
    if (viewName === 'search') loadSearchHistory(); // Another device may have added to it
    if (viewName === 'analytics') loadAnalytics();
}

function openMobileSidebar() {
    DOM.nav.sidebar.classList.add('open');
    DOM.nav.overlay.classList.add('show');
}

function closeMobileSidebar() {
    DOM.nav.sidebar.classList.remove('open');
    DOM.nav.overlay.classList.remove('show');
}

// --- Data Fetching & Rendering ---

// Gets the songs to list, in the chosen order and matching the search box
async function loadSongs() {
    let url = `/api/songs?sort=${state.currentSort}`;
    if (state.searchQuery) url += `&q=${encodeURIComponent(state.searchQuery)}`;
    const res = await authFetch(url);
    if (!res || !res.ok) throw new Error('Failed to fetch library');
    return (await res.json()).songs || [];
}

async function showSongs(songs, query) {
    state.songs = songs;
    // Search results are only for looking: they don't replace the offline copy
    // of the library or change what plays next
    if (!query) {
        await idb.saveLibrary(songs);
        state.queue.sync('library', songs);
    }
    await loadKeptSongs();
    downloadSongs(songs);
    renderLibrary();
    watchSavingSongs();
}

// Updates the list without clearing it first, and only if something changed
async function refreshLibrary() {
    const { searchQuery, currentSort, songs: before } = state;
    let songs;
    try {
        songs = await loadSongs();
    } catch (err) {
        console.warn('Could not refresh the library:', err);
        return;
    }
    // The list on screen was replaced in the meantime, maybe by an older answer
    if (state.searchQuery !== searchQuery || state.currentSort !== currentSort || state.songs !== before) return refreshLibrary();
    if (JSON.stringify(songs) === JSON.stringify(before)) return;

    const old = new Map(before.map(s => [s.id, s]));
    for (const song of songs) {
        if (song.status === 'failed' && ['saving', 'browser'].includes(old.get(song.id)?.status)) {
            showToast(`Could not save ${song.title}`, 'error');
        }
        // A pasted link gets its real name while it may already be playing
        if (state.currentSong?.id === song.id && state.currentSong.title !== song.title) {
            Object.assign(state.currentSong, song);
            updatePlayerUI();
            updateMediaSession();
        }
    }
    // Only the first showing fades in, or the whole list would blink
    DOM.library.songList.classList.add('no-fade');
    await showSongs(songs, searchQuery);
}

async function fetchLibrary() {
    DOM.library.loading.classList.remove('hidden');
    DOM.library.songList.innerHTML = '';
    DOM.library.songList.classList.remove('no-fade');
    
    const query = state.searchQuery;
    try {
        await showSongs(await loadSongs(), query);

    } catch (err) {
        console.error(err);
        try {
            let cachedSongs = await idb.getLibrary();
            if (cachedSongs && cachedSongs.length > 0) {
                // Apply local search filter since the server isn't available
                if (state.searchQuery) {
                    const q = state.searchQuery.toLowerCase();
                    cachedSongs = cachedSongs.filter(s =>
                        (s.title && s.title.toLowerCase().includes(q)) ||
                        (s.artist && s.artist.toLowerCase().includes(q))
                    );
                }
                // Apply local sort
                switch (state.currentSort) {
                    case 'oldest':
                        cachedSongs.sort((a, b) => (a.added_at || '').localeCompare(b.added_at || ''));
                        break;
                    case 'alpha':
                        cachedSongs.sort((a, b) => (a.title || '').localeCompare(b.title || '', undefined, { sensitivity: 'base' }));
                        break;
                    case 'recent':
                    default:
                        cachedSongs.sort((a, b) => (b.added_at || '').localeCompare(a.added_at || ''));
                        break;
                }
                await loadKeptSongs();
                state.songs = cachedSongs;
                renderLibrary();
                if (!query) state.queue.sync('library', state.songs);
                showToast('Offline — showing cached library', 'info');
            } else {
                renderEmptyState(DOM.library.songList, 'Error loading songs. Backend might be down.');
            }
        } catch (idbErr) {
            showToast('Could not load library', 'error');
            renderEmptyState(DOM.library.songList, 'Error loading songs.');
        }
    } finally {
        DOM.library.loading.classList.add('hidden');
    }
}

// --- Saving songs ---

// The server adds a song to the library at once and makes its own copy in the
// background. Until that is done the audio comes from /audio/live, straight
// from YouTube, and this page (not the service worker) keeps it for offline use.
// Songs of free accounts ('browser') never get a server copy: this browser's is
// the only one, and another browser downloads its own the same way.
const AUDIO_CACHE = 'esound-audio-v5'; // Same as in sw.js
const SAVE_ATTEMPTS = 3;
const browserSaves = new Map(); // filename -> { abort } for songs being downloaded
const browserSaveGaveUp = new Set(); // Filenames that failed; the server's copy is used instead
const keptSongs = new Set();    // Filenames stored in this browser
let lastBrowserSave = Promise.resolve();

async function loadKeptSongs() {
    if (!('caches' in window)) return;
    await loadLocalDownloads();
    try {
        const cache = await caches.open(AUDIO_CACHE);
        const keys = await cache.keys();
        keptSongs.clear();
        keys.forEach(req => keptSongs.add(new URL(req.url).pathname.replace('/audio/', '')));
    } catch (e) {
        console.warn('Could not read the audio cache', e);
    }
}

// Where to play a song from. While its live copy is still on the way here, even
// a song the server has finished keeps its live address: the copy about to be
// stored under /audio/ is a different file from the server's.
function audioUrl(song) {
    const { filename, status } = song;
    const live = browserSaves.has(filename) || (status && status !== 'ready' && !keptSongs.has(filename));
    return live ? `/audio/live/${filename}` : `/audio/${filename}`;
}

// True if the song playing could stutter when another download is running
function playbackNeedsNetwork(wanted) {
    if (!state.isPlaying || state.currentBlobUrl) return false;
    if (!state.trackLoaded || state.loading) return true;
    const ahead = bufferedAhead();
    return ahead < wanted && ahead < trackDuration() - state.audio.currentTime - 1;
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// Downloads a newly saved song to this browser, one at a time
function saveInBrowser(song) {
    const { filename } = song;
    if (!localDownloads || !('caches' in window) || browserSaves.has(filename) || browserSaveGaveUp.has(filename) || keptSongs.has(filename)) return;
    const save = { abort: null, cancelled: false };
    browserSaves.set(filename, save);
    lastBrowserSave = lastBrowserSave.then(() => runBrowserSave(filename, save));
}

function cancelBrowserSave(filename) {
    const save = browserSaves.get(filename);
    if (!save) return;
    save.cancelled = true;
    if (save.abort) save.abort.abort();
}

// Downloads the songs this browser doesn't have yet
function downloadSongs(songs) {
    songs.filter(s => s.status === 'saving' || s.status === 'browser').forEach(saveInBrowser);
    cacheSongsForOffline(songs);
}

function cancelAllBrowserSaves() {
    const filenames = [...browserSaves.keys()];
    filenames.forEach(cancelBrowserSave);
    browserSaves.clear(); // So that they can start afresh if this is undone
}

async function runBrowserSave(filename, save) {
    let failures = 0;
    let kept = false;
    while (!save.cancelled && !kept && failures < SAVE_ATTEMPTS) {
        if (playbackNeedsNetwork(20)) {
            await wait(1000);
            continue;
        }
        save.abort = new AbortController();
        let gaveWay = false;
        // Stops as soon as the song playing starts to run short
        const watch = setInterval(() => {
            if (!playbackNeedsNetwork(5)) return;
            gaveWay = true;
            save.abort.abort();
        }, 500);
        try {
            await downloadLiveSong(filename, save);
            kept = !save.cancelled;
        } catch (err) {
            if (gaveWay || save.cancelled) continue;
            failures += 1;
            console.warn(`Could not download ${filename}:`, err);
            if (failures < SAVE_ATTEMPTS) await wait(3000 * failures);
        } finally {
            clearInterval(watch);
        }
    }

    if (browserSaves.get(filename) === save) browserSaves.delete(filename);
    if (kept) keptSongs.add(filename);
    else if (!save.cancelled) browserSaveGaveUp.add(filename);
    document.querySelectorAll(`.offline-sync-indicator[data-filename="${filename}"]`).forEach(el => { el.innerHTML = ''; });
    updateSyncIndicators();
    // The service worker left this song to us, so hand it over
    if (!kept && !save.cancelled) cacheSongsForOffline(state.songs);
}

async function downloadLiveSong(filename, save) {
    const res = await fetch(`/audio/live/${filename}`, { signal: save.abort.signal });
    if (res.status !== 200) throw new Error(`Server returned ${res.status}`);
    const audio = await res.blob();
    const expected = Number(res.headers.get('content-length'));
    if (!audio.size || (expected && audio.size < expected)) throw new Error('Incomplete download');
    if (save.cancelled) return;
    const cache = await caches.open(AUDIO_CACHE);
    // Never swap a stored song for a different file: it may be playing
    if (await cache.match(`/audio/${filename}`)) return;
    await cache.put(`/audio/${filename}`, new Response(audio, {
        headers: {
            'Content-Type': res.headers.get('Content-Type') || 'audio/mp4',
            'Content-Length': audio.size
        }
    }));
}

// Checks back until nothing about the songs on screen is still being worked out
const PLACEHOLDER_TITLE = 'Adding song…'; // Same as in song-saver.js
const isUnfinished = s => s.status === 'saving' || (s.status === 'browser' && s.title === PLACEHOLDER_TITLE);
let savingTimer = null;
function watchSavingSongs() {
    if (savingTimer || !state.songs.some(isUnfinished)) return;
    savingTimer = setTimeout(async () => {
        if (auth.token) await refreshLibrary();
        savingTimer = null;
        if (auth.token) watchSavingSongs();
    }, 3000);
}

async function retrySave(song) {
    browserSaveGaveUp.delete(song.filename);
    try {
        const res = await authFetch(`/api/songs/${song.id}/retry`, { method: 'POST' });
        if (!res || !res.ok) throw new Error('Retry failed');
        await refreshLibrary();
    } catch (err) {
        console.error(err);
        showToast('Could not retry. Check your connection.', 'error');
    }
}

// Ask the service worker to download & cache song audio/artwork in the
// background so the library keeps working with no network at all.
function cacheSongsForOffline(songs) {
    if (!('serviceWorker' in navigator) || !navigator.serviceWorker.controller) return;
    if (!songs || !localDownloads) return;
    // Songs still being saved are downloaded by saveInBrowser
    songs = songs.filter(s => (!s.status || s.status === 'ready') && !browserSaves.has(s.filename));
    if (songs.length === 0) return;
    navigator.serviceWorker.controller.postMessage({
        type: 'CACHE_SONGS',
        playing: state.isPlaying,
        songs: songs.map(s => ({ filename: s.filename, thumbnail: s.thumbnail }))
    });
}

function renderLibrary() {
    const container = DOM.library.songList;
    container.innerHTML = '';
    
    DOM.library.count.textContent = `${state.songs.length} song${state.songs.length !== 1 ? 's' : ''}`;
    
    if (state.songs.length === 0) {
        let msg = state.searchQuery ? 'No songs found matching your search.' : 'Your library is empty. Discover new music or download via URL.';
        renderEmptyState(container, msg);
        return;
    }
    
    state.songs.forEach((song, index) => {
        const item = document.createElement('div');
        item.className = 'song-item';
        // Add active/playing classes if this is the current song
        if (state.currentSong && state.currentSong.id === song.id) {
            item.classList.add('active');
            if (state.isPlaying) item.classList.add('is-playing');
        }
        item.dataset.songId = song.id;
        
        // Thumbnail handling
        let thumbHtml = `<div class="thumb-fallback">${icons.musicNote}</div>`;
        if (song.thumbnail) {
            thumbHtml = `<img class="thumb" src="${song.thumbnail}" alt="${escapeHtml(song.title)}" onerror="this.outerHTML='<div class=\\'thumb-fallback\\'>${icons.musicNote}</div>'">`;
        } else if (song.youtube_id) {
            thumbHtml = `<img class="thumb" src="https://img.youtube.com/vi/${song.youtube_id}/mqdefault.jpg" alt="${escapeHtml(song.title)}" onerror="this.outerHTML='<div class=\\'thumb-fallback\\'>${icons.musicNote}</div>'">`;
        }
        
        item.innerHTML = `
            <div class="offline-sync-indicator" data-filename="${song.filename}" style="width:16px; height:16px; display:flex; align-items:center; justify-content:center; margin-right:8px; flex-shrink:0;"></div>
            ${thumbHtml}
            <div class="song-info-container">
                <div class="title">${escapeHtml(song.title || 'Unknown Title')}</div>
                <div class="artist">${song.status === 'failed' ? 'Not saved' : escapeHtml(song.artist || 'Unknown Artist')}</div>
            </div>
            ${song.status === 'failed' ? '<button class="primary-btn small retry-save-btn">Retry</button>' : ''}
            <div class="playing-eq">
                <div class="eq-bar"></div><div class="eq-bar"></div><div class="eq-bar"></div>
            </div>
            ${song.status === 'failed' ? '' : `<div class="duration">${formatTime(song.duration || 0)}</div>`}
            <div class="song-menu-wrapper">
                <button class="song-menu-btn" title="More options">
                    <svg viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>
                </button>
                <div class="song-menu-dropdown">
                    <button class="song-menu-item add-to-playlist-action" data-id="${song.id}">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
                        <span>Add to Playlist</span>
                    </button>
                    <button class="song-menu-item delete-action" data-id="${song.id}">
                        ${icons.trash}
                        <span>Delete</span>
                    </button>
                </div>
            </div>
        `;
        
        // Play song on click
        item.addEventListener('click', (e) => {
            if (e.target.closest('.song-menu-wrapper, .retry-save-btn')) return;
            playFrom('library', state.songs, index);
        });
        item.querySelector('.retry-save-btn')?.addEventListener('click', (e) => {
            e.currentTarget.disabled = true;
            retrySave(song);
        });
        
        // Three-dot menu toggle
        const menuBtn = item.querySelector('.song-menu-btn');
        const dropdown = item.querySelector('.song-menu-dropdown');
        menuBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            // Close any other open menus
            document.querySelectorAll('.song-menu-dropdown.open').forEach(d => {
                if (d !== dropdown) d.classList.remove('open');
            });
            const willOpen = !dropdown.classList.contains('open');
            dropdown.classList.toggle('open', willOpen);
            if (willOpen) positionDropdown(dropdown);
        });

        // Delete handler
        item.querySelector('.delete-action').addEventListener('click', (e) => {
            e.stopPropagation();
            dropdown.classList.remove('open');
            if (confirm(`Are you sure you want to delete "${song.title}"?`)) {
                deleteSong(song.id);
            }
        });

        // Add to playlist handler
        item.querySelector('.add-to-playlist-action').addEventListener('click', (e) => {
            e.stopPropagation();
            dropdown.classList.remove('open');
            openAddToPlaylistModal(song.id);
        });
        
        container.appendChild(item);
    });
    updateSyncIndicators();
}

function renderEmptyState(container, message) {
    container.innerHTML = `
        <div class="empty-state">
            <svg class="empty-icon" viewBox='0 0 24 24' fill='none' stroke='currentColor' stroke-width='1.5'><circle cx='11' cy='11' r='8'/><path d='M21 21l-4.35-4.35'/></svg>
            <p>${message}</p>
            ${state.currentView === 'library' && !state.searchQuery ? '<button class="primary-btn" onclick="switchView(\'search\')">Discover Music</button>' : ''}
        </div>
    `;
}

// --- Player Logic ---

function showPlayerBar() {
    if (!state.playerVisible) {
        DOM.player.bar.classList.remove('hidden-player');
        state.playerVisible = true;
    }
}

// Tell the service worker to pause/resume background downloads
function sendSyncMessage(type) {
    if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
        navigator.serviceWorker.controller.postMessage({ type });
    }
}

function updateMediaSession() {
    if (!('mediaSession' in navigator)) return;

    if (!state.currentSong) {
        navigator.mediaSession.metadata = null;
        navigator.mediaSession.playbackState = 'none';
        document.title = 'eSound';
        return;
    }

    const song = state.currentSong;
    const title = song.title || 'Unknown Title';
    const artist = song.artist || 'Unknown Artist';

    // Update page title — some Bluetooth receivers fall back to this
    document.title = `${title} — ${artist}`;

    // Build artwork array with multiple sizes for maximum compatibility.
    // Car head units and Bluetooth receivers are picky about which sizes
    // they accept — providing a range covers most devices.
    let artworkSrc = song.thumbnail || '';
    if (!artworkSrc && song.youtube_id) {
        artworkSrc = `https://img.youtube.com/vi/${song.youtube_id}/mqdefault.jpg`;
    }
    const artwork = artworkSrc ? [
        { src: artworkSrc, sizes: '96x96',   type: 'image/jpeg' },
        { src: artworkSrc, sizes: '128x128', type: 'image/jpeg' },
        { src: artworkSrc, sizes: '192x192', type: 'image/jpeg' },
        { src: artworkSrc, sizes: '256x256', type: 'image/jpeg' },
        { src: artworkSrc, sizes: '384x384', type: 'image/jpeg' },
        { src: artworkSrc, sizes: '512x512', type: 'image/jpeg' }
    ] : [];

    navigator.mediaSession.metadata = new MediaMetadata({
        title,
        artist,
        album: 'eSound',
        artwork
    });

    // Explicitly set playback state — many Bluetooth receivers only show
    // metadata when this is actively set rather than relying on autoplay
    navigator.mediaSession.playbackState = state.isPlaying ? 'playing' : 'paused';
}

function updatePositionState() {
    if (!('mediaSession' in navigator) || !navigator.mediaSession.setPositionState) return;
    try {
        navigator.mediaSession.setPositionState({
            duration: trackDuration(),
            playbackRate: state.audio.playbackRate,
            position: state.audio.currentTime
        });
    } catch (e) {}
}

// Called at startup and again whenever audio starts, because iOS ignores
// handlers registered before the page is the phone's "Now Playing" app.
function setupMediaSessionHandlers() {
    if (!('mediaSession' in navigator)) return;

    const handlers = {
        play: resumePlayback,
        pause: () => {
            state.audio.pause();
            setPaused();
        },
        previoustrack: playPrev,
        nexttrack: playNext,
        stop: () => {
            state.audio.pause();
            seekTo(0);
            setPaused();
            navigator.mediaSession.playbackState = 'none';
            document.title = 'eSound';
        },
        // Seek support — lets the car scrub/jump within the track
        seekto: (details) => {
            if (details.seekTime != null && isFinite(trackDuration())) {
                seekTo(details.seekTime);
                updateProgress();
                updatePositionState();
            }
        },
        // Cleared on purpose. On iOS Safari, setting these makes the lock
        // screen show 15-second skip buttons instead of previous/next track.
        seekforward: null,
        seekbackward: null
    };

    for (const [action, handler] of Object.entries(handlers)) {
        try {
            navigator.mediaSession.setActionHandler(action, handler);
        } catch (e) {
            // This browser doesn't know the action
        }
    }
}

// --- Playback state ---

// Every seek we make goes through here, so that jumping back to the start is
// never mistaken for the track looping.
function seekTo(position) {
    state.lastPosition = position;
    state.audio.currentTime = position;
}

// Safari reports twice the real length for some YouTube audio, and would play
// silence for the second half, so trust the length YouTube gave us.
function trackDuration() {
    const { duration } = state.audio;
    const song = state.currentSong;
    const known = song && (song.isPreview || song.youtube_id) ? song.duration : 0;
    return known > 0 && duration > known * 1.5 ? known : duration;
}

// Returns true if the track just finished: it looped back to the start, or
// went past its real length.
function checkForTrackEnd() {
    const { audio, lastPosition } = state;
    if (audio.paused) return false;
    const looped = audio.loop && audio.currentTime <= 1 && lastPosition >= audio.currentTime + 1;
    const pastEnd = trackDuration() < audio.duration && audio.currentTime >= trackDuration();
    if (!looped && !pastEnd) return false;
    onTrackEnd();
    return true;
}

function onTrackEnd() {
    // Unlike reaching the end, pausing keeps the iPhone audio session open
    state.audio.pause();
    seekTo(0);
    playNext();
}

// Changing songs empties the audio element for a moment, and the phone then
// takes the player off the lock screen, sometimes for good. A second, silent
// element covers the gap: it starts before a song ends and stops once the next
// one plays. Every song change starts it, because phones only allow an element
// to play by itself after a tap has started it once.
const lockScreenHolder = new Audio();

function holdLockScreen() {
    if (!lockScreenHolder.paused) return;
    if (!lockScreenHolder.src) {
        lockScreenHolder.src = silence();
        lockScreenHolder.loop = true;
    }
    lockScreenHolder.play().catch(() => {}); // Not allowed: carry on without it
}

function releaseLockScreen() {
    lockScreenHolder.pause();
}

function onPlaying() {
    state.isPlaying = true;
    releaseLockScreen();
    state.failedInARow = 0;
    recordSearchPlay(state.currentSong);
    recordPlay(state.currentSong);
    sendSyncMessage('PAUSE_SYNC');
    updatePlayButtonUI();
    updatePlayerUI();
    updateLibraryPlayingState();
    showPlayerBar();
    setupMediaSessionHandlers();
    updateMediaSession();
    updatePositionState();
}

function setPaused() {
    state.isPlaying = false;
    releaseLockScreen();
    sendSyncMessage('RESUME_SYNC');
    cancelRetry();
    updatePlayButtonUI();
    updateLibraryPlayingState();
    updateMediaSession();
}

function resumePlayback() {
    if (!state.currentSong) return;
    state.isPlaying = true;
    if (state.currentSong.isPreview && !state.trackLoaded && !state.loading) {
        // Its link never worked, so start over with a new one
        loadPreview(state.currentSong);
    } else if (state.audio.error) {
        // The source broke while paused, so play() alone would fail
        cancelRetry();
        reloadTrack();
    } else {
        state.audio.play().catch(onPlayRejected);
    }
    updateMediaSession();
    updatePlayButtonUI();
    updateLibraryPlayingState();
}

function onPlayRejected(err) {
    // AbortError: another track replaced this one. Loading problems also fire
    // the audio element's `error` event, which handles retrying.
    if (err.name !== 'NotAllowedError') return;
    console.error(err);
    setPaused();
}

// Points the player at a new source, starting from the beginning.
function setAudioSource(src, blobUrl = null) {
    cancelRetry();
    state.loading = false;
    state.lastPosition = 0;
    state.trackLoaded = false;
    state.audio.src = src;
    if (state.currentBlobUrl) URL.revokeObjectURL(state.currentBlobUrl);
    state.currentBlobUrl = blobUrl;
}

// --- Recovering from dropped connections ---

// Phones often drop Wi-Fi or switch networks when the screen turns off.
const RETRY_DELAYS_MS = [0, 2000, 5000, 10000, 20000, 30000];
const FIRST_LOAD_RETRIES = 2; // Don't keep trying a file that never opened

function onAudioError() {
    if (!state.isPlaying) return;

    const { retry } = state;
    const limit = state.trackLoaded ? RETRY_DELAYS_MS.length : FIRST_LOAD_RETRIES;
    if (retry.attempts >= limit) {
        if (state.currentSong.isPreview && !state.trackLoaded) {
            skipUnplayable(state.currentSong);
            return;
        }
        showToast('Error playing audio file', 'error');
        // Remember the spot, so pressing play later continues from there
        state.lastPosition = Math.max(state.lastPosition, retry.position);
        setPaused();
        return;
    }
    holdLockScreen();
    retry.failedAt = Math.max(state.lastPosition, retry.position);
    clearTimeout(retry.timer);
    retry.timer = setTimeout(reloadTrack, RETRY_DELAYS_MS[retry.attempts]);
    retry.attempts += 1;
}

function reloadTrack() {
    clearTimeout(state.retry.timer);
    state.retry.timer = null;
    // Continue where the sound stopped once the file has loaded again
    if (state.lastPosition > 0) state.retry.position = state.lastPosition;
    state.lastPosition = 0;
    if (state.currentSong.isPreview && state.retry.attempts >= 2) {
        // The link itself may have expired, so ask for a new one
        loadPreview(state.currentSong, state.retry);
        return;
    }
    state.audio.load();
    state.audio.play().catch(onPlayRejected);
}

// Skips the wait when the phone reconnects or the user opens the app
function retryNow() {
    if (state.retry.timer) reloadTrack();
}

function cancelRetry() {
    clearTimeout(state.retry.timer);
    state.retry = { attempts: 0, position: 0, failedAt: 0, timer: null };
}

// --- Downloading the next song ahead of time ---

const MAX_PRELOAD_BYTES = 60 * 1024 * 1024;

// Seconds of the current song that are loaded but not played yet
function bufferedAhead() {
    const { buffered, currentTime } = state.audio;
    for (let i = 0; i < buffered.length; i++) {
        if (buffered.start(i) <= currentTime + 0.5 && buffered.end(i) > currentTime) return buffered.end(i) - currentTime;
    }
    return 0;
}

// Gets the next song ready, but only while the current one is well ahead: on a
// slow connection the two downloads would otherwise make the music stutter.
function preloadWhenBuffered() {
    if (!state.trackLoaded || !state.currentSong) return;
    const ahead = bufferedAhead();
    const complete = ahead >= trackDuration() - state.audio.currentTime - 1;
    const { nextTrack } = state;
    if (nextTrack && !nextTrack.blobUrl && !nextTrack.done && ahead < 5 && !complete) {
        clearNextTrack();
        return;
    }
    if (state.preparingNext || Date.now() < state.preloadRetryAt) return;
    if (!complete && ahead < 20) return;
    state.preparingNext = true;
    preloadNextTrack().finally(() => { state.preparingNext = false; });
}

// Holds the next song in memory, so that moving on to it with the screen off
// needs neither the network nor the service worker.
async function preloadNextTrack() {
    state.preloadRetryAt = 0;
    if (!state.currentSong) return;
    if (needsMoreSongs() && Date.now() >= state.extendRetryAt) await extendQueue();
    const song = state.queue.next();
    if (!song || (!song.filename && !song.isPreview)) return;
    if (song.isPreview && song.id === state.currentSong.id) {
        // Nothing else to play yet: ask for recommendations again soon
        state.preloadRetryAt = Date.now() + 10000;
        return;
    }
    if (state.nextTrack && state.nextTrack.id === song.id) return;

    clearNextTrack();
    const abort = new AbortController();
    const track = { id: song.id, src: null, blobUrl: null, abort };
    state.nextTrack = track;
    try {
        const src = song.isPreview ? await lookUpStream(song) : audioUrl(song);
        if (state.nextTrack !== track) return; // The user picked something else
        track.src = src;
        const res = await fetch(src, { signal: abort.signal });
        if (res.status !== 200) throw new Error(`Server returned ${res.status}`);
        if (Number(res.headers.get('content-length')) > MAX_PRELOAD_BYTES) {
            abort.abort();
            track.done = true;
            return; // Too big to hold in memory; it will be streamed instead
        }
        const blob = await res.blob();
        if (state.nextTrack === track) track.blobUrl = URL.createObjectURL(blob);
    } catch (err) {
        if (state.nextTrack !== track) return;
        console.warn('Could not preload the next song:', err);
        state.nextTrack = null;
        // Not available on YouTube: drop it now rather than when it's needed
        if (err.unplayable) state.queue.remove(song.id);
        state.preloadRetryAt = Date.now() + 10000;
    }
}

function clearNextTrack() {
    if (!state.nextTrack) return;
    state.nextTrack.abort.abort();
    if (state.nextTrack.blobUrl) URL.revokeObjectURL(state.nextTrack.blobUrl);
    state.nextTrack = null;
}

// --- YouTube songs from For You and Discover ---

function toPreviewSong(item) {
    return {
        id: `youtube:${item.id}`,
        videoId: item.id,
        title: item.title,
        artist: item.channel || 'YouTube',
        thumbnail: item.thumbnail || `https://img.youtube.com/vi/${item.id}/mqdefault.jpg`,
        duration: item.durationSeconds || 0,
        isPreview: true
    };
}

// Asks the server where to stream a song from. This can take several seconds.
async function lookUpStream(song) {
    const url = encodeURIComponent(`https://www.youtube.com/watch?v=${song.videoId}`);
    const res = await authFetch(`/api/stream-url?url=${url}`);
    if (!res || !res.ok) {
        const err = new Error('Could not get stream URL');
        err.unplayable = Boolean(res) && (res.status === 400 || res.status === 500);
        throw err;
    }
    const data = await res.json();
    if (data.duration) song.duration = data.duration;
    return data.streamUrl;
}

// Thirty seconds of silence, made on first use. Browsers can leave very short
// sounds, about five seconds, off the lock screen.
function silence() {
    if (!silence.url) {
        const rate = 8000;
        const size = rate * 30;
        const wav = new DataView(new ArrayBuffer(44 + size));
        const text = (at, value) => [...value].forEach((c, i) => wav.setUint8(at + i, c.charCodeAt(0)));
        text(0, 'RIFF'); wav.setUint32(4, 36 + size, true); text(8, 'WAVEfmt ');
        wav.setUint32(16, 16, true); wav.setUint16(20, 1, true); wav.setUint16(22, 1, true);
        wav.setUint32(24, rate, true); wav.setUint32(28, rate, true);
        wav.setUint16(32, 1, true); wav.setUint16(34, 8, true);
        text(36, 'data'); wav.setUint32(40, size, true);
        new Uint8Array(wav.buffer, 44).fill(128);
        silence.url = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }));
    }
    return silence.url;
}

// Looks up a YouTube song and plays it. Silence plays in the meantime: phones
// only let a page start sound right after a tap, or while it is already playing.
async function loadPreview(song, retry = null) {
    setAudioSource(silence());
    state.loading = true;
    state.audio.loop = true;
    state.audio.play().catch(() => {});

    const cancelled = () => state.currentSong !== song || !state.loading;
    let src = null;
    for (const delay of RETRY_DELAYS_MS) {
        await new Promise(resolve => setTimeout(resolve, delay));
        if (cancelled()) return; // Another song was picked
        try {
            src = await lookUpStream(song);
            break;
        } catch (err) {
            console.error(err);
            if (cancelled()) return;
            if (err.unplayable) return skipUnplayable(song);
        }
    }
    if (cancelled()) return;
    if (!src) return stopPreview();
    setAudioSource(src);
    if (retry) state.retry = { ...retry, timer: null };
    if (state.isPlaying) state.audio.play().catch(onPlayRejected);
}

// Moves past a YouTube song that won't play, unless they all seem to fail
function skipUnplayable(song) {
    state.failedInARow += 1;
    state.queue.remove(song.id);
    if (state.isPlaying && state.failedInARow < 3 && state.queue.next()) {
        showToast(`Could not play ${song.title}, skipping`, 'error');
        playNext();
        return;
    }
    stopPreview();
}

function stopPreview() {
    state.audio.pause();
    state.loading = false;
    setPaused();
    showToast('Error playing preview', 'error');
}

// For You and Discover never run out: they go on with songs YouTube Music
// recommends after the last one in the queue.
function needsMoreSongs() {
    return ['foryou', 'discover'].includes(state.queue.source) && state.queue.remaining() < 2;
}

let extending = null;
function extendQueue() {
    if (!extending) extending = addRecommendedSongs().finally(() => { extending = null; });
    return extending;
}

async function addRecommendedSongs() {
    const { queue } = state;
    const list = queue.list;
    const last = queue.last();
    if (!last) return;
    let items = [];
    try {
        const res = await authFetch(`/api/up-next?videoId=${last.videoId}`);
        if (res && res.ok) items = (await res.json()).items;
    } catch (err) {
        console.warn('Could not get recommended songs:', err);
    }
    if (queue.list !== list) return; // Something else started playing
    const added = queue.append(items.map(toPreviewSong));
    state.extendRetryAt = added ? 0 : Date.now() + 30000;
    // No recommendations, e.g. for a video that isn't music
    if (!added && queue.source === 'discover') queue.append(state.searchResults.map(toPreviewSong));
}

// Plays a song from a list and queues the rest of that list. `source` is
// 'library' or a playlist id.
function playFrom(source, songs, index) {
    if (index < 0 || index >= songs.length) return;
    return playSong(state.queue.start(source, songs, index));
}

// Plays a song that is already in the queue.
function playSong(song) {
    state.queue.moveTo(song);
    state.currentSong = song;
    state.playToRecord = song;
    
    state.isPlaying = true;
    holdLockScreen();
    updateMediaSession();
    // Offline saving waits while music plays, so it can't starve the stream
    sendSyncMessage('PAUSE_SYNC');

    const track = state.nextTrack && state.nextTrack.id === song.id ? state.nextTrack : null;
    if (track && (track.blobUrl || track.src)) {
        state.nextTrack = null; // The player owns the blob from here
        if (!track.blobUrl) track.abort.abort();
        setAudioSource(track.blobUrl || track.src, track.blobUrl);
    } else {
        clearNextTrack();
        if (song.isPreview) {
            updatePlayerUI();
            updatePlayButtonUI();
            updateLibraryPlayingState();
            showPlayerBar();
            return loadPreview(song);
        }
        if (!song.filename) {
            state.audio.pause();
            setPaused();
            showToast('Audio file not found', 'error');
            return;
        }
        setAudioSource(audioUrl(song));
    }

    state.audio.play().catch(onPlayRejected);
}

function togglePlay() {
    if (!state.currentSong && state.songs.length > 0) {
        // If nothing playing, play first song
        playFrom('library', state.songs, 0);
        return;
    }
    
    if (!state.currentSong) return;
    
    if (state.isPlaying) {
        state.audio.pause();
        setPaused();
    } else {
        resumePlayback();
    }
}

async function playNext() {
    const song = state.currentSong;
    if (needsMoreSongs() && state.queue.remaining() < 1) {
        state.loading = true; // The song that just ended is done, so ignore its events
        await extendQueue();
        if (state.currentSong !== song) return; // Another song was picked meanwhile
        state.loading = false;
    }
    const next = state.queue.next();
    if (next) playSong(next);
    else playFrom('library', state.songs, 0);
}

function playPrev() {
    const previous = state.queue.previous();
    
    // If we're more than 3 seconds in, just restart current song
    if (!previous || state.audio.currentTime > 3) {
        seekTo(0);
        return;
    }
    
    playSong(previous);
}

function toggleShuffle() {
    state.queue.setShuffle(!state.queue.shuffled);
    
    if (state.queue.shuffled) {
        DOM.player.btnShuffle.classList.add('active');
        DOM.player.btnMode.classList.remove('active');
        DOM.fsPlayer.btnShuffle.classList.add('active');
        DOM.fsPlayer.btnMode.classList.remove('active');
        showToast('Shuffle enabled', 'info');
    } else {
        DOM.player.btnShuffle.classList.remove('active');
        DOM.player.btnMode.classList.add('active');
        DOM.fsPlayer.btnShuffle.classList.remove('active');
        DOM.fsPlayer.btnMode.classList.add('active');
        showToast('Sequential play enabled', 'info');
    }
}

// --- Player UI Updates ---

function updatePlayButtonUI() {
    const icon = state.isPlaying ? icons.pause : icons.play;
    DOM.player.btnPlay.innerHTML = icon;
    DOM.fsPlayer.btnPlay.innerHTML = icon;
}

function updatePlayerUI() {
    if (!state.currentSong) return;
    
    const title = state.currentSong.title || 'Unknown Title';
    const artist = state.currentSong.artist || 'Unknown Artist';

    DOM.player.title.textContent = title;
    DOM.player.artist.textContent = artist;
    DOM.fsPlayer.title.textContent = title;
    DOM.fsPlayer.artist.textContent = artist;
    
    // Thumb
    let thumbSrc = '';
    if (state.currentSong.thumbnail) thumbSrc = state.currentSong.thumbnail;
    else if (state.currentSong.youtube_id) thumbSrc = `https://img.youtube.com/vi/${state.currentSong.youtube_id}/mqdefault.jpg`;
    
    if (thumbSrc) {
        DOM.player.thumb.src = thumbSrc;
        DOM.player.thumb.style.display = 'block';
        DOM.player.thumbFallback.style.display = 'none';

        DOM.fsPlayer.thumb.src = thumbSrc;
        DOM.fsPlayer.thumb.style.display = 'block';
        DOM.fsPlayer.thumbFallback.style.display = 'none';
        DOM.fsPlayer.backdrop.style.setProperty('--fs-backdrop-image', `url("${thumbSrc}")`);
    } else {
        DOM.player.thumb.style.display = 'none';
        DOM.player.thumbFallback.style.display = 'flex';

        DOM.fsPlayer.thumb.style.display = 'none';
        DOM.fsPlayer.thumbFallback.style.display = 'flex';
        DOM.fsPlayer.backdrop.style.setProperty('--fs-backdrop-image', 'none');
    }
}

function updateLibraryPlayingState() {
    // Remove active classes from all
    document.querySelectorAll('.song-item').forEach(el => {
        el.classList.remove('active', 'is-playing');
    });
    
    if (!state.currentSong) return;
    
    // Add to current
    const currentEl = document.querySelector(`:is(#song-list, #search-history-list) .song-item[data-song-id="${CSS.escape(state.currentSong.id)}"]`);
    if (currentEl) {
        currentEl.classList.add('active');
        if (state.isPlaying) {
            currentEl.classList.add('is-playing');
        }
    }
}

function updateProgress() {
    if (!trackDuration()) return;
    
    const percent = (state.audio.currentTime / trackDuration()) * 100;
    const currentText = formatTime(state.audio.currentTime);

    DOM.player.progressBar.style.width = `${percent}%`;
    DOM.player.timeCurrent.textContent = currentText;

    DOM.fsPlayer.progressBar.style.width = `${percent}%`;
    DOM.fsPlayer.timeCurrent.textContent = currentText;
}

function updateVolumeSliderCSS(val) {
    const bg = `linear-gradient(to right, var(--accent) ${val}%, rgba(255,255,255,0.1) ${val}%)`;
    DOM.player.volumeSlider.style.background = bg;
    DOM.fsPlayer.volumeSlider.style.background = bg;
}

// --- Downloads & API ---

async function performYTSearch() {
    const query = DOM.search.input.value.trim();
    if (!query) return;
    
    const source = state.searchSource || 'ytmusic';

    state.searchOpen = true;
    renderSearchHistory();
    DOM.search.loading.classList.remove('hidden');
    DOM.search.results.innerHTML = '';
    
    try {
        const res = await authFetch(`/api/search?q=${encodeURIComponent(query)}&source=${source}`);
        if (!res || !res.ok) throw new Error('Search failed');
        const data = await res.json();
        if (!state.searchOpen) return; // The search box was emptied meanwhile
        
        if (!data.results || data.results.length === 0) {
            renderEmptyState(DOM.search.results, `No results found on ${source === 'ytmusic' ? 'YouTube Music' : 'YouTube'}.`);
            return;
        }
        
        state.searchResults = data.results;
        data.results.forEach(item => {
            DOM.search.results.appendChild(createTrackCard(item, () => playFromSearch(item)));
        });
        
    } catch (err) {
        console.error(err);
        if (!state.searchOpen) return;
        showToast('Search error', 'error');
        renderEmptyState(DOM.search.results, 'An error occurred while searching.');
    } finally {
        DOM.search.loading.classList.add('hidden');
    }
}

// A YouTube song or video with Play and Save buttons, used by Discover and For
// You. `play` starts the song, and may return a promise.
function createTrackCard(item, play) {
    const card = document.createElement('div');
    card.className = 'search-result-card';
    const vidUrl = item.url || `https://youtube.com/watch?v=${item.id}`;
    card.innerHTML = `
        <div class="card-thumb-wrapper">
            <img class="card-thumb" src="${item.thumbnail || `https://img.youtube.com/vi/${item.id}/mqdefault.jpg`}" alt="${escapeHtml(item.title)}">
            ${item.duration ? `<span class="card-duration">${item.duration}</span>` : ''}
        </div>
        <div class="card-info">
            <div class="card-title">${escapeHtml(item.title)}</div>
            <div class="card-channel">${escapeHtml(item.channel || 'YouTube')}</div>
            <div class="card-actions">
                <button class="primary-btn small play-btn-card" data-url="${vidUrl}">
                    Play
                </button>
                <button class="primary-btn small dl-btn" data-url="${vidUrl}">
                    Save
                </button>
            </div>
        </div>
    `;

    card.querySelector('.play-btn-card').addEventListener('click', (e) => {
        const btn = e.currentTarget;
        const originalText = btn.textContent;
        btn.textContent = '...';
        Promise.resolve(play()).finally(() => {
            btn.textContent = originalText;
        });
    });

    card.querySelector('.dl-btn').addEventListener('click', (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        btn.textContent = 'Saving...';
        btn.dataset.saving = 'true';
        downloadURL(btn.dataset.url, {
            title: item.title,
            artist: item.channel,
            duration: item.durationSeconds,
            thumbnail: item.thumbnail
        }).then(success => {
            delete btn.dataset.saving;
            if (success) {
                btn.textContent = 'Saved';
                btn.style.background = 'var(--success)';
            } else {
                btn.disabled = false;
                btn.textContent = 'Retry';
            }
        });
    });
    return card;
}

// --- For You ---
const FOR_YOU_MAX_AGE_MS = 30 * 60 * 1000;

function refreshForYouIfStale() {
    if (state.currentView !== 'foryou' || document.hidden || !auth.token) return;
    const { userId, loadedAt } = state.forYou;
    if (userId === auth.user?.id && Date.now() - loadedAt < FOR_YOU_MAX_AGE_MS) return;
    fetchRecommendations();
}

async function fetchRecommendations({ refresh = false } = {}) {
    const { groups: container, loading, refreshBtn } = DOM.forYou;
    if (state.forYou.loading) return;
    // Don't replace a card whose song is still being saved
    if (container.querySelector('[data-saving]')) return;

    const userId = auth.user?.id;
    // Never show one user's picks to the next person who signs in
    if (state.forYou.userId !== userId) container.innerHTML = '';
    state.forYou = { userId, loadedAt: Date.now(), loading: true };
    refreshBtn.disabled = true;
    loading.classList.remove('hidden');

    try {
        const res = await authFetch(`/api/recommendations${refresh ? '?refresh=true' : ''}`);
        if (!res || auth.user?.id !== userId) return;
        if (!res.ok) throw new Error('Recommendations failed');
        const { groups } = await res.json();
        if (container.querySelector('[data-saving]')) return;
        renderRecommendations(groups);
        // Look again next time the page opens, once something has been saved
        if (!groups.length) state.forYou.loadedAt = 0;
    } catch (err) {
        console.error(err);
        // Keep earlier picks on screen, and try again in 5 minutes
        state.forYou.loadedAt = Date.now() - FOR_YOU_MAX_AGE_MS + 5 * 60 * 1000;
        if (container.querySelector('.search-result-card')) {
            showToast('Could not refresh recommendations', 'error');
        } else {
            renderEmptyState(container, 'Could not load recommendations. Check your connection and tap Refresh.');
        }
    } finally {
        state.forYou.loading = false;
        refreshBtn.disabled = false;
        loading.classList.add('hidden');
    }
}

function renderRecommendations(groups) {
    const container = DOM.forYou.groups;
    container.innerHTML = '';
    if (!groups.length) {
        renderEmptyState(container, 'Save a song from YouTube and recommendations based on it will appear here.');
        return;
    }
    // Playing one song goes on through the rest of the page
    const songs = groups.flatMap(group => group.items).map(toPreviewSong);
    groups.forEach(group => {
        const section = document.createElement('section');
        section.className = 'foryou-group';
        const heading = document.createElement('h2');
        heading.textContent = `Because you saved ${group.basedOn.title}`;
        const cards = document.createElement('div');
        cards.className = 'search-results';
        group.items.forEach(item => {
            const play = () => playFrom('foryou', songs, songs.findIndex(s => s.videoId === item.id));
            cards.appendChild(createTrackCard({ ...item, duration: formatTime(item.durationSeconds) }, play));
        });
        section.append(heading, cards);
        container.appendChild(section);
    });
}

// Saves a pasted YouTube link, or searches for anything else
async function addTrack(e) {
    e.preventDefault();
    const { input, addBtn } = DOM.forYou;
    const text = input.value.trim();
    if (!text || addBtn.disabled) return;

    if (!/^(https?:\/\/)?([\w-]+\.)*(youtube\.com|youtu\.be)\//i.test(text)) {
        input.value = '';
        DOM.search.input.value = text;
        switchView('search');
        performYTSearch();
        return;
    }

    addBtn.disabled = true;
    addBtn.textContent = 'Adding...';
    const saved = await downloadURL(/^https?:/i.test(text) ? text : `https://${text}`);
    addBtn.disabled = false;
    addBtn.textContent = 'Add';
    if (saved) {
        input.value = '';
        if (!DOM.forYou.groups.querySelector('.search-result-card')) fetchRecommendations();
    }
}

async function performDownload() {
    const url = DOM.download.input.value.trim();
    if (!url) return;
    
    DOM.download.btn.disabled = true;
    DOM.download.btn.textContent = 'Saving...';
    DOM.download.status.className = 'status-message hidden';
    
    const success = await downloadURL(url);
    
    DOM.download.btn.disabled = false;
    DOM.download.btn.textContent = 'Download Audio';
    
    if (success) {
        DOM.download.input.value = '';
    }
}

// Saves a YouTube song to the library. `details` is what the page already knows
// about it, so that it can be listed at once.
async function downloadURL(url, details = {}) {
    try {
        const res = await authFetch('/api/download', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...details, url })
        });
        if (!res) return false;
        
        const data = await res.json();
        
        if (res.ok) {
            if (data.alreadyExists) {
                showToast('Song already exists in library', 'info');
            } else {
                showToast(data.song.status === 'browser' && localDownloads ? 'Added. Downloading to this browser' : 'Saved to your library', 'success');
                addRecentDownload(data.song);
            }
            browserSaveGaveUp.delete(data.song.filename);
            await refreshLibrary();
            return true;
        } else {
            throw new Error(data.error || 'Download failed');
        }
    } catch (err) {
        console.error(err);
        showToast(err.message || 'Download failed', 'error');
        return false;
    }
}

function addRecentDownload(song) {
    if (!song) return;
    
    const container = DOM.download.recent;
    // Remove empty state if present
    const emptyState = container.querySelector('.empty-state');
    if (emptyState) emptyState.remove();
    
    const item = document.createElement('div');
    item.className = 'song-item';
    
    let thumbHtml = `<div class="thumb-fallback">${icons.musicNote}</div>`;
    if (song.thumbnail) {
        thumbHtml = `<img class="thumb" src="${song.thumbnail}" onerror="this.outerHTML='<div class=\\'thumb-fallback\\'>${icons.musicNote}</div>'">`;
    }
    
    item.innerHTML = `
        ${thumbHtml}
        <div class="song-info-container">
            <div class="title">${escapeHtml(song.title || 'Unknown')}</div>
            <div class="artist">Saved just now</div>
        </div>
        <button class="primary-btn small" onclick="switchView('library'); playSongById('${song.id}')">Play</button>
    `;
    
    container.prepend(item);
}

// Helper to play a newly downloaded song
window.playSongById = function(id) {
    const index = state.songs.findIndex(s => s.id === id || s.id == id); // loose equal for safety
    playFrom('library', state.songs, index);
};

async function deleteSong(id) {
    try {
        const res = await authFetch(`/api/songs/${id}`, { method: 'DELETE' });
        if (!res || !res.ok) throw new Error('Delete failed');
        
        showToast('Song deleted', 'success');
        const deleted = state.songs.find(s => s.id === id);
        if (deleted) cancelBrowserSave(deleted.filename);
        state.queue.remove(id);
        
        // If playing the deleted song, stop it
        if (state.currentSong && (state.currentSong.id === id || state.currentSong.id == id)) {
            state.audio.pause();
            state.currentSong = null;
            setPaused();
            DOM.player.bar.classList.add('hidden-player');
            state.playerVisible = false;
        }
        
        // Refresh
        fetchLibrary();
    } catch (err) {
        console.error(err);
        showToast('Failed to delete song', 'error');
    }
}

// --- Utilities ---

function formatTime(seconds) {
    if (isNaN(seconds) || seconds < 0) return '0:00';
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins}:${secs.toString().padStart(2, '0')}`;
}

function escapeHtml(unsafe) {
    if (!unsafe) return '';
    return unsafe
         .replace(/&/g, "&amp;")
         .replace(/</g, "&lt;")
         .replace(/>/g, "&gt;")
         .replace(/"/g, "&quot;")
         .replace(/'/g, "&#039;");
}

function showToast(message, type = 'info') {
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.textContent = message;
    
    DOM.toastContainer.appendChild(toast);
    
    // Trigger animation
    setTimeout(() => toast.classList.add('show'), 10);
    
    // Remove after 4s
    setTimeout(() => {
        toast.classList.remove('show');
        setTimeout(() => toast.remove(), 300);
    }, 4000);
}

// Start app
// Flip the menu upward when it would overflow the viewport bottom
function positionDropdown(dropdown) {
    dropdown.classList.remove('flip-up');
    const rect = dropdown.getBoundingClientRect();
    if (rect.bottom > window.innerHeight - 8) dropdown.classList.add('flip-up');
}

// Close song menus when clicking anywhere outside
document.addEventListener('click', () => {
    document.querySelectorAll('.song-menu-dropdown.open').forEach(d => d.classList.remove('open'));
});
document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') document.querySelectorAll('.song-menu-dropdown.open').forEach(d => d.classList.remove('open'));
});
window.addEventListener('scroll', () => {
    document.querySelectorAll('.song-menu-dropdown.open').forEach(d => d.classList.remove('open'));
}, true);

document.addEventListener('DOMContentLoaded', init);

// ─── Playlist Logic ──────────────────────────────────────────────────────────

async function fetchPlaylists() {
    try {
        const res = await authFetch('/api/playlists');
        if (!res || !res.ok) throw new Error('Failed');
        const data = await res.json();
        state.playlists = data.playlists || [];
        await idb.savePlaylists(state.playlists);
        renderSidebarPlaylists();
    } catch (err) {
        console.error('Failed to fetch playlists', err);
        try {
            const cachedPlaylists = await idb.getPlaylists();
            if (cachedPlaylists) {
                state.playlists = cachedPlaylists;
                renderSidebarPlaylists();
            }
        } catch (e) {}
    }
}

function renderSidebarPlaylists() {
    const container = document.getElementById('sidebar-playlist-list');
    if (!container) return;
    container.innerHTML = '';

    if (state.playlists.length === 0) {
        container.innerHTML = '<div class="sidebar-playlists-empty">No playlists yet</div>';
        return;
    }

    state.playlists.forEach(pl => {
        const item = document.createElement('div');
        item.className = 'sidebar-playlist-item' + (state.currentPlaylistId === pl.id ? ' active' : '');
        item.innerHTML = `
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>
            <span class="sidebar-playlist-name">${escapeHtml(pl.name)}</span>
            <span class="sidebar-playlist-count">${pl.song_count || 0}</span>
        `;
        item.addEventListener('click', () => {
            closeMobileSidebar();
            openPlaylist(pl.id, pl.name);
        });
        container.appendChild(item);
    });
}

async function openPlaylist(playlistId, playlistName) {
    state.currentPlaylistId = playlistId;

    // Highlight in sidebar
    renderSidebarPlaylists();

    // Show playlist view
    document.querySelectorAll('.view').forEach(v => v.classList.add('hidden-view'));
    const view = document.getElementById('view-playlist');
    view.classList.remove('hidden-view');
    document.getElementById('playlist-view-name').textContent = playlistName || 'Playlist';

    // Deactivate nav buttons
    document.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('active'));

    // Load songs
    try {
        const res = await authFetch(`/api/playlists/${playlistId}/songs`);
        if (!res || !res.ok) throw new Error('Failed');
        const data = await res.json();
        const songs = data.songs || [];
        state.queue.sync(playlistId, songs);
        await idb.savePlaylistSongs(playlistId, songs);
        renderPlaylistSongs(songs, playlistId);
    } catch (err) {
        console.error(err);
        try {
            const cachedSongs = await idb.getPlaylistSongs(playlistId);
            if (cachedSongs) {
                renderPlaylistSongs(cachedSongs, playlistId);
                showToast('Offline — showing cached playlist', 'info');
            } else {
                showToast('Could not load playlist', 'error');
            }
        } catch (e) {
            showToast('Could not load playlist', 'error');
        }
    }
}

function renderPlaylistSongs(songs, playlistId) {
    const container = document.getElementById('playlist-song-list');
    container.innerHTML = '';

    if (songs.length === 0) {
        container.innerHTML = '<div class="empty-state small" style="padding:32px 0">No songs in this playlist yet.<br>Use the ⋮ menu beside any song to add.</div>';
        return;
    }

    songs.forEach((song, index) => {
        const item = document.createElement('div');
        item.className = 'song-item';

        let thumbHtml = `<div class="thumb-fallback">${icons.musicNote}</div>`;
        if (song.thumbnail) {
            thumbHtml = `<img class="thumb" src="${song.thumbnail}" alt="" onerror="this.outerHTML='<div class=\\'thumb-fallback\\'>${icons.musicNote}</div>'">`;
        } else if (song.youtube_id) {
            thumbHtml = `<img class="thumb" src="https://img.youtube.com/vi/${song.youtube_id}/mqdefault.jpg" alt="" onerror="this.outerHTML='<div class=\\'thumb-fallback\\'>${icons.musicNote}</div>'">`;
        }

        item.innerHTML = `
            <div class="offline-sync-indicator" data-filename="${song.filename}" style="width:16px; height:16px; display:flex; align-items:center; justify-content:center; margin-right:8px; flex-shrink:0;"></div>
            ${thumbHtml}
            <div class="song-info-container">
                <div class="title">${escapeHtml(song.title || 'Unknown Title')}</div>
                <div class="artist">${escapeHtml(song.artist || 'Unknown Artist')}</div>
            </div>
            <div class="duration">${formatTime(song.duration || 0)}</div>
            <div class="song-menu-wrapper">
                <button class="song-menu-btn" title="More options">
                    <svg viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>
                </button>
                <div class="song-menu-dropdown">
                    <button class="song-menu-item remove-from-pl-action">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="5" y1="12" x2="19" y2="12"/></svg>
                        <span>Remove from playlist</span>
                    </button>
                </div>
            </div>
        `;

        item.addEventListener('click', (e) => {
            if (e.target.closest('.song-menu-wrapper')) return;
            playFrom(playlistId, songs, index);
        });

        const menuBtn = item.querySelector('.song-menu-btn');
        const dropdown = item.querySelector('.song-menu-dropdown');
        menuBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            document.querySelectorAll('.song-menu-dropdown.open').forEach(d => { if (d !== dropdown) d.classList.remove('open'); });
            const willOpen = !dropdown.classList.contains('open');
            dropdown.classList.toggle('open', willOpen);
            if (willOpen) positionDropdown(dropdown);
        });

        item.querySelector('.remove-from-pl-action').addEventListener('click', async (e) => {
            e.stopPropagation();
            dropdown.classList.remove('open');
            try {
                await authFetch(`/api/playlists/${playlistId}/songs/${song.id}`, { method: 'DELETE' });
                showToast('Removed from playlist', 'success');
                openPlaylist(playlistId, document.getElementById('playlist-view-name').textContent);
                fetchPlaylists();
            } catch (err) {
                showToast('Could not remove song', 'error');
            }
        });

        container.appendChild(item);
    });
    updateSyncIndicators();
}

// ─── Add to Playlist Modal ───────────────────────────────────────────────────

let modalTargetSongId = null;

function openAddToPlaylistModal(songId) {
    modalTargetSongId = songId;
    renderModalPlaylists();
    document.getElementById('playlist-modal').classList.remove('hidden');
    document.getElementById('new-playlist-name').value = '';
}

function closeAddToPlaylistModal() {
    document.getElementById('playlist-modal').classList.add('hidden');
    modalTargetSongId = null;
}

function renderModalPlaylists() {
    const container = document.getElementById('modal-playlist-list');
    container.innerHTML = '';

    if (state.playlists.length === 0) {
        container.innerHTML = '<div class="modal-empty">No playlists yet. Create one below.</div>';
        return;
    }

    state.playlists.forEach(pl => {
        const btn = document.createElement('button');
        btn.className = 'modal-playlist-option';
        btn.innerHTML = `
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>
            <span>${escapeHtml(pl.name)}</span>
            <span class="pl-count">${pl.song_count || 0} songs</span>
        `;
        btn.addEventListener('click', () => addSongToPlaylistAndClose(pl.id, pl.name));
        container.appendChild(btn);
    });
}

async function addSongToPlaylistAndClose(playlistId, playlistName) {
    if (!modalTargetSongId) return;
    try {
        const res = await authFetch(`/api/playlists/${playlistId}/songs`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ songId: modalTargetSongId })
        });
        if (!res || !res.ok) throw new Error('Failed');
        showToast(`Added to "${playlistName}"`, 'success');
        closeAddToPlaylistModal();
        fetchPlaylists();
        // Refresh playlist view if currently open
        if (state.currentPlaylistId === playlistId) {
            openPlaylist(playlistId, playlistName);
        }
    } catch (err) {
        showToast('Could not add to playlist', 'error');
    }
}

// Wire up modal & playlist UI events
document.addEventListener('DOMContentLoaded', () => {
    // Close modal
    document.getElementById('playlist-modal-close').addEventListener('click', closeAddToPlaylistModal);
    document.getElementById('playlist-modal').addEventListener('click', (e) => {
        if (e.target === document.getElementById('playlist-modal')) closeAddToPlaylistModal();
    });

    // Create new playlist & add from modal
    document.getElementById('modal-create-playlist-btn').addEventListener('click', async () => {
        const name = document.getElementById('new-playlist-name').value.trim();
        if (!name) return;
        try {
            const res = await authFetch('/api/playlists', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name })
            });
            const data = res && await res.json();
            if (!res || !res.ok) throw new Error('Failed');
            state.playlists.unshift(data.playlist);
            renderSidebarPlaylists();
            await addSongToPlaylistAndClose(data.playlist.id, data.playlist.name);
        } catch (err) {
            showToast('Could not create playlist', 'error');
        }
    });

    // New playlist button in sidebar
    document.getElementById('new-playlist-btn').addEventListener('click', async () => {
        const name = prompt('Playlist name:');
        if (!name || !name.trim()) return;
        try {
            const res = await authFetch('/api/playlists', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: name.trim() })
            });
            const data = res && await res.json();
            if (!res || !res.ok) throw new Error('Failed');
            state.playlists.unshift(data.playlist);
            renderSidebarPlaylists();
            showToast(`Playlist "${name.trim()}" created`, 'success');
        } catch (err) {
            showToast('Could not create playlist', 'error');
        }
    });

    // Back button in playlist view
    document.getElementById('playlist-back-btn').addEventListener('click', () => {
        state.currentPlaylistId = null;
        renderSidebarPlaylists();
        switchView('library');
    });

    // Delete playlist button
    document.getElementById('delete-playlist-btn').addEventListener('click', async () => {
        const name = document.getElementById('playlist-view-name').textContent;
        if (!confirm(`Delete playlist "${name}"? Songs will not be deleted.`)) return;
        try {
            await authFetch(`/api/playlists/${state.currentPlaylistId}`, { method: 'DELETE' });
            showToast('Playlist deleted', 'success');
            state.playlists = state.playlists.filter(p => p.id !== state.currentPlaylistId);
            state.currentPlaylistId = null;
            renderSidebarPlaylists();
            switchView('library');
        } catch (err) {
            showToast('Could not delete playlist', 'error');
        }
    });
});