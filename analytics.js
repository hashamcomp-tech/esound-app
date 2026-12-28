// Usage analytics: what people do in eSound, on what device and, if they choose
// to share it, where. Nothing is recorded about anyone who hasn't agreed to
// public/terms.html, which describes all of this. Keep the two in step, and
// raise TERMS_VERSION when the terms change so that everyone is asked again.

const express = require('express');

const TERMS_VERSION = 1;
const KEEP_DAYS = 365;
const DAY_MS = 24 * 60 * 60 * 1000;
const LOCATION_CHOICES = ['off', 'approximate', 'exact'];

function text(value, max = 200) {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined;
}

// "Chrome on Android". Only the names, because the full text identifies a
// device far more closely than the numbers here need.
function describeBrowser(userAgent = '') {
  const find = names => names.find(([, pattern]) => pattern.test(userAgent))?.[0];
  const browser = find([
    ['Edge', /Edg/], ['Opera', /OPR\//], ['Samsung Internet', /SamsungBrowser/], ['Firefox', /Firefox|FxiOS/],
    ['Chrome', /Chrome|CriOS/], ['Safari', /Safari/]
  ]);
  const system = find([
    ['iPhone', /iPhone/], ['iPad', /iPad/], ['Android', /Android/], ['Windows', /Windows/], ['Mac', /Mac OS X/], ['Linux', /Linux/]
  ]);
  return [browser, system].filter(Boolean).join(' on ') || 'Unknown device';
}

// What the browser may report, and which parts of it are kept
const FROM_BROWSER = {
  open: body => ({
    language: text(body.language, 35),
    timezone: text(body.timezone, 60),
    screen: /^\d{1,5}x\d{1,5}$/.test(body.screen) ? body.screen : undefined,
    installed: body.installed === true
  }),
  play: body => {
    const title = text(body.title);
    return title && { title, artist: text(body.artist) };
  },
  location: (body, choice) => {
    const { latitude, longitude, accuracy } = body;
    if (!(Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180)) return null;
    // One decimal is about 11 km. The browser rounds too, before sending.
    const digits = choice === 'exact' ? 5 : 1;
    return {
      latitude: Number(Number(latitude).toFixed(digits)),
      longitude: Number(Number(longitude).toFixed(digits)),
      choice,
      accuracy: choice === 'exact' && accuracy >= 0 ? Math.round(accuracy) : undefined
    };
  }
};

function createAnalytics({ db, requireAuth, ownerName }) {
  // The owner is the oldest account, which the server makes on its first run,
  // unless ESOUND_OWNER names another. Nobody can sign up into that position.
  function isOwner(userId) {
    const owner = ownerName ? db.getUserByUsername(ownerName) : db.getOldestUser();
    return Boolean(owner) && owner.id === userId;
  }

  const agreed = user => user?.terms_version === TERMS_VERSION && user.usage_data === 1;

  // Recording must never break what the person was doing.
  function record(req, userId, type, details = {}) {
    try {
      if (!agreed(db.getUserById(userId))) return;
      db.addEvent({ user_id: userId, type, at: Date.now(), device: describeBrowser(req.get('user-agent')), details: JSON.stringify(details) });
    } catch (error) {
      console.error('Could not record usage:', error);
    }
  }

  function agree(userId) {
    db.updateUser(userId, { terms_version: TERMS_VERSION, terms_at: Date.now(), usage_data: 1 });
  }

  function describe(user) {
    return {
      answered: user.terms_version === TERMS_VERSION,
      usageData: agreed(user),
      location: agreed(user) ? user.location_choice : 'off',
      locationAsked: user.location_choice !== null,
      owner: isOwner(user.id)
    };
  }

  function removeOld() {
    db.deleteEventsBefore(Date.now() - KEEP_DAYS * DAY_MS);
  }

  const router = express.Router();
  router.use(['/privacy', '/events', '/analytics'], requireAuth, (req, res, next) => {
    req.account = db.getUserById(req.user.id);
    if (!req.account) return res.status(404).json({ error: 'User not found' });
    res.set('Cache-Control', 'no-store');
    next();
  });

  router.get('/privacy', (req, res) => res.json(describe(req.account)));

  router.put('/privacy', (req, res) => {
    const { usageData, location } = req.body;
    const { id } = req.account;
    if (usageData !== undefined && typeof usageData !== 'boolean') return res.status(400).json({ error: 'usageData must be true or false' });
    if (location !== undefined && !LOCATION_CHOICES.includes(location)) return res.status(400).json({ error: `location must be ${LOCATION_CHOICES.join(', ')}` });

    if (usageData === true) agree(id);
    if (usageData === false) {
      db.updateUser(id, { terms_version: TERMS_VERSION, usage_data: 0, location_choice: 'off' });
      db.deleteEvents(id);
    } else if (location !== undefined) {
      if (!agreed(db.getUserById(id)) && location !== 'off') return res.status(409).json({ error: 'Turn on usage data first' });
      // A more private choice also applies to what is already stored
      if (location !== 'exact') db.deleteEvents(id, 'location');
      db.updateUser(id, { location_choice: location });
    }
    res.json(describe(db.getUserById(id)));
  });

  router.post('/events', (req, res) => {
    const { type } = req.body;
    if (!Object.hasOwn(FROM_BROWSER, String(type))) return res.status(400).json({ error: 'Unknown event' });
    const { location } = describe(req.account);
    if (type === 'location' && (location || 'off') === 'off') return res.status(403).json({ error: 'Location is not shared' });
    const details = FROM_BROWSER[type](req.body, location);
    if (!details) return res.status(400).json({ error: 'Invalid event' });
    record(req, req.user.id, type, details);
    res.sendStatus(204);
  });

  router.get('/analytics', (req, res) => {
    if (!isOwner(req.user.id)) return res.status(403).json({ error: 'Only the owner can see this' });
    const now = Date.now();
    const parse = event => ({ ...event, details: JSON.parse(event.details) });
    res.json({
      ...db.getEventTotals(now - 30 * DAY_MS),
      topSongs: db.getTopSongs(now - 30 * DAY_MS),
      people: db.getUsage().map(person => ({
        username: person.username,
        joined: person.created_at,
        agreed: agreed(person),
        answered: person.terms_version === TERMS_VERSION,
        lastSeen: person.last_seen,
        device: person.device,
        plays: person.plays,
        place: person.place ? { ...JSON.parse(person.place), at: person.place_at } : null
      })),
      recent: db.getRecentEvents(50).map(parse)
    });
  });

  return { router, record, agree, removeOld };
}

module.exports = { createAnalytics, describeBrowser, TERMS_VERSION };
