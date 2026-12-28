// The Analytics page, which only the owner's account can open.
// Uses authFetch and escapeHtml from app.js.

const EVENT_WORDS = { signup: 'Signed up', signin: 'Signed in', open: 'Opened eSound', play: 'Played', save: 'Saved', search: 'Searched for' };

function usageTime(ms) {
    return ms ? new Date(ms).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '';
}

function usageSong({ title, artist }) {
    return escapeHtml([title, artist].filter(Boolean).join(' by '));
}

function usageEvent({ type, details }) {
    const what = type === 'search' ? escapeHtml(details.query || '') : usageSong(details);
    return `${EVENT_WORDS[type] || escapeHtml(type)} ${what}`;
}

function usagePlace(place) {
    if (!place) return 'Not shared';
    const { latitude, longitude, choice, at } = place;
    const zoom = choice === 'exact' ? 16 : 10;
    const url = `https://www.openstreetmap.org/?mlat=${latitude}&mlon=${longitude}#map=${zoom}/${latitude}/${longitude}`;
    return `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${choice === 'exact' ? 'Exact' : 'Approximate'}</a>, ${usageTime(at)}`;
}

function usageTable(title, headings, rows, empty) {
    const table = `
        <div class="usage-scroll"><table class="usage-table">
            <thead><tr>${headings.map(h => `<th scope="col">${h}</th>`).join('')}</tr></thead>
            <tbody>${rows.map(cells => `<tr>${cells.map(cell => `<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody>
        </table></div>`;
    return `<section class="usage-section"><h2>${title}</h2>${rows.length ? table : `<p class="usage-note">${empty}</p>`}</section>`;
}

async function loadAnalytics() {
    const content = document.getElementById('analytics-content');
    const userId = auth.user?.id;
    let data;
    try {
        const res = await authFetch('/api/analytics');
        if (!res) return;
        if (!res.ok) throw new Error(`Server returned ${res.status}`);
        data = await res.json();
    } catch (err) {
        console.warn('Could not load analytics:', err);
        content.innerHTML = '<p class="usage-note">Could not load this. Check your connection.</p>';
        return;
    }
    if (auth.user?.id !== userId) return;

    const agreement = person => person.agreed ? 'Agreed' : person.answered ? 'Said no' : 'Not asked yet';
    content.innerHTML = `
        <dl class="usage-totals">
            <div><dt>People active, last 30 days</dt><dd>${data.activePeople}</dd></div>
            <div><dt>Songs played</dt><dd>${data.plays}</dd></div>
            <div><dt>Searches</dt><dd>${data.searches}</dd></div>
        </dl>
        ${usageTable('People', ['Name', 'Recording', 'Last seen', 'Device', 'Songs played', 'Location'], data.people.map(person => [
            escapeHtml(person.username), agreement(person), usageTime(person.lastSeen), escapeHtml(person.device || ''), person.plays, usagePlace(person.place)
        ]), 'Nobody yet.')}
        ${usageTable('Most played, last 30 days', ['Song', 'Times'], data.topSongs.map(song => [usageSong(song), song.plays]), 'No songs played yet.')}
        ${usageTable('Latest activity', ['When', 'Who', 'What', 'Device'], data.recent.map(event => [
            usageTime(event.at), escapeHtml(event.username), usageEvent(event), escapeHtml(event.device || '')
        ]), 'Nothing yet. It fills up as people agree to the terms.')}
        <p class="usage-note">Only people who agreed to the terms are recorded. Everything is deleted after a year.</p>`;
}
