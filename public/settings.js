// The Settings page, opened from the profile name in the sidebar.
// Uses authFetch, showToast, switchView and the song saving code from app.js.

// Whether this browser downloads songs. It is stored as a cache entry that only
// exists while the setting is off, because the service worker needs it too.
// Same names as in sw.js.
const SETTINGS_CACHE = 'esound-settings';
const LOCAL_DOWNLOADS_OFF = '/settings/local-downloads-off';
let localDownloads = true;

let cloudSettings = null; // Last answer from /api/settings, null if unknown

const settingsPage = {
    local: document.getElementById('local-downloads'),
    localHelp: document.getElementById('local-downloads-help'),
    cloud: document.getElementById('cloud-sync'),
    cloudHelp: document.getElementById('cloud-sync-help'),
    note: document.getElementById('settings-note')
};

async function loadLocalDownloads() {
    try {
        const cache = await caches.open(SETTINGS_CACHE);
        localDownloads = !await cache.match(LOCAL_DOWNLOADS_OFF);
    } catch (e) {
        console.warn('Could not read the local downloads setting', e);
    }
}

async function openSettings() {
    closeMobileSidebar();
    switchView('settings');
    document.getElementById('settings-username').textContent = auth.user?.username || '';
    document.getElementById('settings-email').textContent = auth.user?.email || 'None';
    renderProfilePhoto();
    if ('caches' in window) await loadLocalDownloads();
    renderSettings();
    renderPrivacySettings();
    await Promise.all([loadCloudSettings(), loadPrivacy()]);
}

async function loadCloudSettings() {
    const userId = auth.user?.id;
    let settings = null;
    try {
        const res = await authFetch('/api/settings');
        if (res && res.ok) settings = await res.json();
    } catch { /* offline */ }
    if (auth.user?.id !== userId) return;
    cloudSettings = settings;
    renderSettings();
}

function renderSettings() {
    const { local, localHelp, cloud, cloudHelp, note } = settingsPage;
    const canDownload = 'caches' in window;
    local.disabled = !canDownload;
    local.checked = canDownload && localDownloads;
    localHelp.textContent = canDownload
        ? 'Download your songs to this browser, so they play offline. Songs already downloaded stay when you turn this off.'
        : 'This browser can only download songs when eSound is opened at a secure (https) address.';

    cloud.disabled = !cloudSettings?.cloudSyncAvailable;
    cloud.checked = Boolean(cloudSettings?.cloudSync);
    if (!cloudSettings) cloudHelp.textContent = 'Connect to the internet to see or change this.';
    else if (!cloudSettings.cloudSyncAvailable) cloudHelp.textContent = 'Keeping copies of your songs on the eSound server needs Pro.';
    else cloudHelp.textContent = 'Keep a copy of songs you save on the eSound server, for all your devices. Songs already there stay when you turn this off.';

    note.classList.toggle('hidden', !cloudSettings || local.checked || cloud.checked);
}

async function setLocalDownloads(on) {
    settingsPage.local.disabled = true;
    try {
        const cache = await caches.open(SETTINGS_CACHE);
        if (on) await cache.delete(LOCAL_DOWNLOADS_OFF);
        else await cache.put(LOCAL_DOWNLOADS_OFF, new Response('off'));
        localDownloads = on;
        if (on) {
            browserSaveGaveUp.clear();
            await loadKeptSongs();
            downloadSongs(state.songs);
            updateSyncIndicators();
        } else {
            cancelAllBrowserSaves();
            sendSyncMessage('STOP_SYNC');
            document.querySelectorAll('.offline-sync-indicator').forEach(el => { el.innerHTML = ''; });
            updateSyncIndicators();
        }
    } catch (err) {
        console.error(err);
        showToast('Could not change this setting', 'error');
    }
    renderSettings();
}

async function setCloudSync(on) {
    const userId = auth.user?.id;
    settingsPage.cloud.disabled = true;
    try {
        const res = await authFetch('/api/settings', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ cloudSync: on })
        });
        if (!res || auth.user?.id !== userId) return;
        const data = await res.json();
        if (!res.ok) throw new Error(data.error);
        cloudSettings = data;
        // Songs may have started or stopped being copied
        refreshLibrary();
    } catch (err) {
        console.error(err);
        showToast('Could not change cloud sync. Check your connection.', 'error');
    }
    renderSettings(); // Puts the switch back if it failed
}

function clearSettings() {
    cloudSettings = null;
    if (state.currentView === 'settings') switchView('library');
}

document.getElementById('profile-btn').addEventListener('click', openSettings);
settingsPage.local.addEventListener('change', (e) => setLocalDownloads(e.target.checked));
settingsPage.cloud.addEventListener('change', (e) => setCloudSync(e.target.checked));
