// The list below the search bar in Discover: songs this user played from a
// search, newest first. The server keeps it, so it is the same on every device.
// Uses authFetch, toPreviewSong, playFrom and the search code from app.js.

const searchHistory = {
    section: document.getElementById('search-history'),
    list: document.getElementById('search-history-list'),
    invitation: DOM.search.results.innerHTML, // What the page says before any search
    items: []
};

async function requestSearchHistory(path = '', options = {}) {
    const userId = auth.user?.id;
    const res = await authFetch(`/api/search-history${path}`, options);
    if (!res || auth.user?.id !== userId) return;
    if (!res.ok) throw new Error(`Server returned ${res.status}`);
    searchHistory.items = (await res.json()).items;
    if (auth.user?.id !== userId) return clearSearchHistory();
    renderSearchHistory();
}

function loadSearchHistory() {
    // Offline there is nothing to play from YouTube, so keep what is on screen
    return requestSearchHistory().catch(err => console.warn('Could not load played searches:', err));
}

// Called whenever sound starts. Only counts a song the user picked in Discover,
// once each time they pick it, and not the recommendations that follow it.
function recordSearchPlay(song) {
    if (!song?.fromSearch) return;
    song.fromSearch = false;
    requestSearchHistory('', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            videoId: song.videoId,
            title: song.title,
            artist: song.artist,
            duration: song.duration,
            thumbnail: song.thumbnail
        })
    }).catch(err => console.warn('Could not remember this song:', err));
}

function playFromSearch(item) {
    return playFrom('discover', [{ ...toPreviewSong(item), fromSearch: true }], 0);
}

function renderSearchHistory() {
    const { section, list, items } = searchHistory;
    // Search results take the place of the list until the search box is emptied
    section.classList.toggle('hidden', state.searchOpen || !items.length);
    if (!state.searchOpen) {
        DOM.search.results.innerHTML = items.length ? '' : searchHistory.invitation;
    }

    list.innerHTML = '';
    items.forEach(item => {
        const row = document.createElement('div');
        row.className = 'song-item';
        row.dataset.songId = toPreviewSong(item).id;
        row.innerHTML = `
            <img class="thumb" src="${escapeHtml(toPreviewSong(item).thumbnail)}" alt="">
            <div class="song-info-container">
                <div class="title">${escapeHtml(item.title)}</div>
                <div class="artist">${escapeHtml(item.channel)}</div>
            </div>
            ${item.durationSeconds ? `<div class="duration">${formatTime(item.durationSeconds)}</div>` : ''}
            <button class="icon-btn" title="Remove from this list" aria-label="Remove ${escapeHtml(item.title)} from this list">
                <svg viewBox='0 0 24 24' fill='none' stroke='currentColor' stroke-width='2'><path d='M18 6L6 18M6 6l12 12'/></svg>
            </button>
        `;
        row.addEventListener('click', () => playFromSearch(item));
        row.querySelector('.icon-btn').addEventListener('click', (e) => {
            e.stopPropagation();
            removeFromSearchHistory(item.id);
        });
        list.appendChild(row);
    });
    updateLibraryPlayingState();
}

function removeFromSearchHistory(videoId) {
    return requestSearchHistory(`/${videoId}`, { method: 'DELETE' }).catch(err => {
        console.error(err);
        showToast('Could not remove this song. Check your connection.', 'error');
    });
}

function closeSearch() {
    state.searchOpen = false;
    renderSearchHistory();
}

function clearSearchHistory() {
    searchHistory.items = [];
    DOM.search.input.value = '';
    closeSearch();
}

DOM.search.input.addEventListener('input', (e) => {
    if (state.searchOpen && !e.target.value.trim()) closeSearch();
});
