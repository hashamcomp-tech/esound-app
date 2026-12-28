// Agreement to the terms, the choice to share a location, and sending what was
// agreed to. The server decides what is recorded (analytics.js there).
// Uses authFetch, showToast and state from app.js.

let privacy = null; // Last answer from /api/privacy, null if unknown
let openRecordedFor = null; // User id, so that each visit counts once

const privacyPage = {
    modal: document.getElementById('privacy-modal'),
    title: document.getElementById('privacy-title'),
    error: document.getElementById('privacy-error'),
    usage: document.getElementById('usage-data'),
    location: document.getElementById('location-choice')
};

async function requestPrivacy(changes) {
    const userId = auth.user?.id;
    const res = await authFetch('/api/privacy', changes && {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(changes)
    });
    if (!res || auth.user?.id !== userId) return;
    if (!res.ok) throw new Error(`Server returned ${res.status}`);
    const answer = await res.json();
    if (auth.user?.id !== userId) return;
    privacy = answer;
    document.getElementById('nav-analytics').classList.toggle('hidden', !privacy.owner);
    renderPrivacySettings();
    renderPrivacyQuestion();
}

async function loadPrivacy() {
    try {
        await requestPrivacy();
    } catch (err) {
        return console.warn('Could not load the privacy settings:', err); // Offline: ask another time
    }
    recordVisit();
}

function clearPrivacy() {
    privacy = null;
    openRecordedFor = null;
    privacyPage.modal.classList.add('hidden');
    document.getElementById('nav-analytics').classList.add('hidden');
    document.getElementById('analytics-content').innerHTML = '';
    if (state.currentView === 'analytics') switchView('library');
}

// ─── Recording ───────────────────────────────────────────────────────────────

function sendEvent(type, details) {
    if (!privacy?.usageData) return;
    authFetch('/api/events', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type, ...details })
    }).catch(() => { /* Not worth bothering anyone about */ });
}

function recordVisit() {
    if (!privacy?.usageData || openRecordedFor === auth.user?.id) return;
    openRecordedFor = auth.user?.id;
    sendEvent('open', {
        language: navigator.language,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        screen: `${screen.width}x${screen.height}`,
        installed: matchMedia('(display-mode: standalone)').matches || navigator.standalone === true
    });
    if (privacy.locationAsked) shareLocation();
}

// Called whenever sound starts, and counts each song once each time it is played.
function recordPlay(song) {
    if (!song || state.playToRecord !== song) return;
    state.playToRecord = null;
    sendEvent('play', { title: song.title, artist: song.artist });
}

// The browser asks the person for permission the first time. Resolves to false
// if there is no location to be had.
function shareLocation() {
    const choice = privacy?.location;
    if (!choice || choice === 'off') return Promise.resolve(true);
    if (!navigator.geolocation) return Promise.resolve(false);
    return new Promise(resolve => {
        navigator.geolocation.getCurrentPosition(({ coords }) => {
            // They may have changed their mind while the browser was looking
            if (privacy?.location === choice) {
                const round = value => choice === 'exact' ? value : Math.round(value * 10) / 10;
                sendEvent('location', {
                    latitude: round(coords.latitude),
                    longitude: round(coords.longitude),
                    accuracy: choice === 'exact' ? coords.accuracy : undefined
                });
            }
            resolve(true);
        }, () => resolve(false), { enableHighAccuracy: choice === 'exact', timeout: 20000, maximumAge: 10 * 60 * 1000 });
    });
}

// ─── The question ────────────────────────────────────────────────────────────

function renderPrivacyQuestion() {
    const askTerms = !privacy.answered;
    const askLocation = privacy.usageData && !privacy.locationAsked;
    const { modal, title, error } = privacyPage;
    const wasHidden = modal.classList.contains('hidden');
    modal.classList.toggle('hidden', !askTerms && !askLocation);
    document.getElementById('terms-step').classList.toggle('hidden', !askTerms);
    document.getElementById('location-step').classList.toggle('hidden', askTerms);
    title.textContent = askTerms ? 'Terms and privacy' : 'Share your location?';
    error.textContent = '';
    if (wasHidden && (askTerms || askLocation)) modal.querySelector('.privacy-card').focus();
}

async function answerPrivacy(changes) {
    const buttons = privacyPage.modal.querySelectorAll('button');
    buttons.forEach(button => { button.disabled = true; });
    try {
        await changePrivacy(changes);
    } catch (err) {
        console.error(err);
        privacyPage.error.textContent = 'Could not save your answer. Check your connection and try again.';
    } finally {
        buttons.forEach(button => { button.disabled = false; });
    }
}

async function changePrivacy(changes) {
    await requestPrivacy(changes);
    recordVisit();
    if (changes.location && !await shareLocation()) {
        showToast('Your browser did not give eSound your location. You can allow it in the browser\'s settings for this site.', 'error');
    }
}

// ─── Settings ────────────────────────────────────────────────────────────────

function renderPrivacySettings() {
    const { usage, location } = privacyPage;
    usage.disabled = !privacy;
    usage.checked = Boolean(privacy?.usageData);
    location.disabled = !privacy?.usageData;
    location.value = privacy?.location || 'off';
}

async function setPrivacy(changes) {
    privacyPage.usage.disabled = true;
    privacyPage.location.disabled = true;
    try {
        await changePrivacy(changes);
    } catch (err) {
        console.error(err);
        showToast('Could not change this. Check your connection.', 'error');
    }
    renderPrivacySettings(); // Puts it back if it failed
}

document.getElementById('terms-agree').addEventListener('click', () => answerPrivacy({ usageData: true }));
document.getElementById('terms-decline').addEventListener('click', () => answerPrivacy({ usageData: false }));
document.querySelectorAll('[data-location]').forEach(button => {
    button.addEventListener('click', () => answerPrivacy({ location: button.dataset.location }));
});
privacyPage.usage.addEventListener('change', (e) => setPrivacy({ usageData: e.target.checked }));
privacyPage.location.addEventListener('change', (e) => setPrivacy({ location: e.target.value }));
