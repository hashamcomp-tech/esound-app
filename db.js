const Database = require('better-sqlite3');
const path = require('path');
const { dataDir } = require('./config');

const DB_PATH = process.env.ESOUND_DB_PATH || path.join(dataDir, 'esound.db');

let db = null;

// Initialize the database (must be called before using any other function).
// better-sqlite3 writes each change to disk as it happens, so there is no
// separate save step.
async function initialize() {
  db = new Database(DB_PATH);
  db.pragma('journal_mode = WAL');

  // Users table
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      email TEXT UNIQUE,
      password_hash TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Songs table
  db.exec(`
    CREATE TABLE IF NOT EXISTS songs (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      title TEXT NOT NULL,
      artist TEXT DEFAULT 'Unknown Artist',
      duration REAL DEFAULT 0,
      filename TEXT NOT NULL UNIQUE,
      thumbnail TEXT,
      youtube_id TEXT,
      filesize INTEGER DEFAULT 0,
      added_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Migration: add user_id column to existing songs table if missing
  const songColumns = db.prepare('PRAGMA table_info(songs)').all().map(c => c.name);
  if (!songColumns.includes('user_id')) {
    db.exec('ALTER TABLE songs ADD COLUMN user_id TEXT');
  }

  // Migration: whether the server has its own copy yet: 'saving', 'ready' or
  // 'failed', or 'browser' if only the user's browser keeps the song. Songs from before this column all have one.
  if (!songColumns.includes('status')) {
    db.exec("ALTER TABLE songs ADD COLUMN status TEXT NOT NULL DEFAULT 'ready'");
  }

  // Migration: drop old UNIQUE constraint on youtube_id (it's now per-user).
  // Auto-indexes backing a UNIQUE constraint can't be dropped, so ignore errors.
  try { db.exec('DROP INDEX IF EXISTS sqlite_autoindex_songs_2'); } catch (e) { /* ignore */ }

  // Migration: when the user's Pro plan ends, in milliseconds since 1970
  const userColumns = db.prepare('PRAGMA table_info(users)').all().map(c => c.name);
  if (!userColumns.includes('pro_until')) {
    db.exec('ALTER TABLE users ADD COLUMN pro_until INTEGER');
  }

  // Migration: the cloud sync setting, 1 if the user wants copies on the server
  if (!userColumns.includes('cloud_sync')) {
    db.exec('ALTER TABLE users ADD COLUMN cloud_sync INTEGER NOT NULL DEFAULT 1');
  }

  // Migration: the terms this user answered last and when they agreed (see
  // analytics.js), whether their usage is recorded, and what they share of
  // their location: 'off', 'approximate' or 'exact'. All empty until asked.
  for (const [name, type] of Object.entries({ terms_version: 'INTEGER', terms_at: 'INTEGER', usage_data: 'INTEGER', location_choice: 'TEXT' })) {
    if (!userColumns.includes(name)) db.exec(`ALTER TABLE users ADD COLUMN ${name} ${type}`);
  }

  // Migration: the file name of the user's profile photo, in the avatars folder
  if (!userColumns.includes('avatar')) db.exec('ALTER TABLE users ADD COLUMN avatar TEXT');

  // What people who agreed to it do in eSound. at is in milliseconds, and
  // details is JSON whose fields depend on the type.
  db.exec(`
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY,
      user_id TEXT NOT NULL,
      type TEXT NOT NULL,
      at INTEGER NOT NULL,
      device TEXT,
      details TEXT NOT NULL DEFAULT '{}'
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS events_by_user ON events (user_id, type, at)');
  db.exec('CREATE INDEX IF NOT EXISTS events_by_time ON events (at)');

  // Payments for the Pro plan. status is 'pending', 'paid' or 'failed', amount
  // is in the currency's smallest unit (paisa), and times are in milliseconds.
  db.exec(`
    CREATE TABLE IF NOT EXISTS payments (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      mode TEXT NOT NULL,
      reference TEXT NOT NULL,
      amount INTEGER NOT NULL,
      days INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      code TEXT,
      message TEXT,
      created_at INTEGER NOT NULL,
      settled_at INTEGER,
      UNIQUE (provider, reference)
    )
  `);

  // Songs played from a search in Discover. played_at is in milliseconds.
  db.exec(`
    CREATE TABLE IF NOT EXISTS search_plays (
      user_id TEXT NOT NULL,
      video_id TEXT NOT NULL,
      title TEXT NOT NULL,
      artist TEXT,
      duration REAL DEFAULT 0,
      thumbnail TEXT,
      played_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, video_id)
    )
  `);

  // Playlists
  db.exec(`
    CREATE TABLE IF NOT EXISTS playlists (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS playlist_songs (
      playlist_id TEXT NOT NULL,
      song_id TEXT NOT NULL,
      added_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (playlist_id, song_id)
    )
  `);

  return db;
}

// Run a query and return the first row, or null.
function one(sql, params = []) {
  return db.prepare(sql).get(params) ?? null;
}

function all(sql, params = []) {
  return db.prepare(sql).all(params);
}

function run(sql, params = []) {
  return db.prepare(sql).run(params);
}

// ─── User functions ───────────────────────────────────────────────────────────

function createUser({ id, username, email, password_hash }) {
  run(
    'INSERT INTO users (id, username, email, password_hash) VALUES (?, ?, ?, ?)',
    [id, username, email || null, password_hash]
  );
}

function getUserByEmail(email) {
  return one('SELECT * FROM users WHERE email = ?', [email]);
}

function getUserByUsername(username) {
  return one('SELECT * FROM users WHERE username = ?', [username]);
}

function getUserById(id) {
  return one('SELECT * FROM users WHERE id = ?', [id]);
}

function getOldestUser() {
  return one('SELECT * FROM users ORDER BY created_at, rowid LIMIT 1');
}

function getUserCount() {
  return one('SELECT COUNT(*) as count FROM users').count;
}

function getAllUsernames() {
  return all('SELECT username FROM users ORDER BY username COLLATE NOCASE').map(r => r.username);
}

function updateUser(id, fields) {
  const allowed = ['username', 'email', 'password_hash', 'cloud_sync', 'terms_version', 'terms_at', 'usage_data', 'location_choice', 'avatar'];
  const sets = [];
  const values = [];
  for (const [key, val] of Object.entries(fields)) {
    if (allowed.includes(key)) {
      sets.push(`${key} = ?`);
      values.push(val);
    }
  }
  if (sets.length === 0) return;
  values.push(id);
  run(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, values);
}

// ─── Song functions (all scoped by user_id) ───────────────────────────────────

function addSong({ id, user_id, title, artist, duration, filename, thumbnail, youtube_id, filesize, status }) {
  run(
    `INSERT OR IGNORE INTO songs (id, user_id, title, artist, duration, filename, thumbnail, youtube_id, filesize, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      user_id || null,
      title,
      artist || 'Unknown Artist',
      duration || 0,
      filename,
      thumbnail || null,
      youtube_id || null,
      filesize || 0,
      status || 'ready'
    ]
  );
}

function getSongs(userId, sort = 'recent', searchQuery = '') {
  let query = 'SELECT * FROM songs WHERE user_id = ?';
  const params = [userId];

  if (searchQuery) {
    query += ' AND (title LIKE ? OR artist LIKE ?)';
    params.push(`%${searchQuery}%`, `%${searchQuery}%`);
  }

  switch (sort) {
    case 'oldest':
      query += ' ORDER BY added_at ASC';
      break;
    case 'alpha':
      query += ' ORDER BY title COLLATE NOCASE ASC';
      break;
    case 'recent':
    default:
      query += ' ORDER BY added_at DESC';
      break;
  }

  return all(query, params);
}

function getSongById(id, userId) {
  return one('SELECT * FROM songs WHERE id = ? AND user_id = ?', [id, userId]);
}

function deleteSong(id, userId) {
  const song = getSongById(id, userId);
  if (song) {
    run('DELETE FROM songs WHERE id = ? AND user_id = ?', [id, userId]);
  }
  return song;
}

function getSongByYoutubeId(ytId, userId) {
  if (!ytId) return null;
  return one('SELECT * FROM songs WHERE youtube_id = ? AND user_id = ?', [ytId, userId]);
}

// For serving audio, where only the file name is known.
function getSongByFilename(filename) {
  return one('SELECT * FROM songs WHERE filename = ?', [filename]);
}

// Songs whose saving was cut short. For browser-only songs that means the title
// is still the given placeholder.
function getUnfinishedSongs(placeholder) {
  return all("SELECT * FROM songs WHERE status = 'saving' OR (status = 'browser' AND title = ?) ORDER BY added_at DESC", [placeholder]);
}

function getBrowserSongs(userId) {
  return all("SELECT * FROM songs WHERE status = 'browser' AND user_id = ? ORDER BY added_at DESC", [userId]);
}

// Songs still waiting for their server copy are kept in the browser instead
function stopSavingSongs(userId) {
  run("UPDATE songs SET status = 'browser' WHERE status = 'saving' AND user_id = ?", [userId]);
}

function getUsersWithBrowserSongs() {
  return all("SELECT * FROM users WHERE id IN (SELECT user_id FROM songs WHERE status = 'browser')");
}

function updateSong(id, fields) {
  const allowed = ['title', 'artist', 'duration', 'thumbnail', 'filesize', 'status'];
  const names = Object.keys(fields).filter(name => allowed.includes(name));
  if (names.length === 0) return;
  run(`UPDATE songs SET ${names.map(name => `${name} = ?`).join(', ')} WHERE id = ?`, [...names.map(name => fields[name]), id]);
}

function getSongCount(userId) {
  if (userId) {
    return one('SELECT COUNT(*) as count FROM songs WHERE user_id = ?', [userId]).count;
  }
  return one('SELECT COUNT(*) as count FROM songs').count;
}

// ─── Payment functions ────────────────────────────────────────────────────────

function addPayment({ id, user_id, provider, mode, reference, amount, days, created_at }) {
  run(
    `INSERT INTO payments (id, user_id, provider, mode, reference, amount, days, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, user_id, provider, mode, reference, amount, days, created_at]
  );
}

function getPaymentById(id, userId) {
  return one('SELECT * FROM payments WHERE id = ? AND user_id = ?', [id, userId]);
}

function getPaymentByReference(provider, reference) {
  return one('SELECT * FROM payments WHERE provider = ? AND reference = ?', [provider, reference]);
}

function getPendingPayments(createdBefore) {
  return all("SELECT * FROM payments WHERE status = 'pending' AND created_at <= ? ORDER BY created_at", [createdBefore]);
}

function countPaymentsSince(userId, since) {
  return one('SELECT COUNT(*) as count FROM payments WHERE user_id = ? AND created_at > ?', [userId, since]).count;
}

// Records how a payment ended, and adds its days of Pro if it was paid. The
// same result can arrive more than once, but a payment only counts once.
function settlePayment(id, { status, code, message }, now) {
  return db.transaction(() => {
    const payment = one('SELECT * FROM payments WHERE id = ?', [id]);
    if (payment.status === 'paid') return payment;
    run(
      'UPDATE payments SET status = ?, code = ?, message = ?, settled_at = ? WHERE id = ?',
      [status, code || null, message || null, status === 'pending' ? null : now, id]
    );
    if (status === 'paid') {
      // Paying early adds to the time that is left
      run(
        'UPDATE users SET pro_until = MAX(COALESCE(pro_until, 0), ?) + ? WHERE id = ?',
        [now, payment.days * 24 * 60 * 60 * 1000, payment.user_id]
      );
    }
    return one('SELECT * FROM payments WHERE id = ?', [id]);
  })();
}

function _migrateToAdmin(adminId) {
  run('UPDATE songs SET user_id = ? WHERE user_id IS NULL', [adminId]);
}

// ─── Search history functions ─────────────────────────────────────────────────

const MAX_SEARCH_PLAYS = 20;

function getSearchPlays(userId) {
  return all('SELECT * FROM search_plays WHERE user_id = ? ORDER BY played_at DESC, rowid DESC', [userId]);
}

// Puts a song at the top of the user's list, and drops the oldest past the limit.
function addSearchPlay({ user_id, video_id, title, artist, duration, thumbnail, played_at }) {
  db.transaction(() => {
    run(
      `INSERT OR REPLACE INTO search_plays (user_id, video_id, title, artist, duration, thumbnail, played_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [user_id, video_id, title, artist || null, duration || 0, thumbnail || null, played_at]
    );
    getSearchPlays(user_id).slice(MAX_SEARCH_PLAYS).forEach(play => deleteSearchPlay(play.video_id, user_id));
  })();
}

function deleteSearchPlay(videoId, userId) {
  run('DELETE FROM search_plays WHERE video_id = ? AND user_id = ?', [videoId, userId]);
}

// ─── Usage functions ──────────────────────────────────────────────────────────

function addEvent({ user_id, type, at, device, details }) {
  run('INSERT INTO events (user_id, type, at, device, details) VALUES (?, ?, ?, ?, ?)', [user_id, type, at, device, details]);
}

// Deletes everything recorded about a user, or only one type of it.
function deleteEvents(userId, type = null) {
  run('DELETE FROM events WHERE user_id = ? AND (? IS NULL OR type = ?)', [userId, type, type]);
}

function deleteEventsBefore(time) {
  run('DELETE FROM events WHERE at < ?', [time]);
}

function getEventTotals(since) {
  return one(
    `SELECT COUNT(DISTINCT user_id) AS activePeople,
            COUNT(CASE WHEN type = 'play' THEN 1 END) AS plays,
            COUNT(CASE WHEN type = 'search' THEN 1 END) AS searches
     FROM events WHERE at >= ?`,
    [since]
  );
}

function getTopSongs(since) {
  return all(
    `SELECT json_extract(details, '$.title') AS title, json_extract(details, '$.artist') AS artist, COUNT(*) AS plays
     FROM events WHERE type = 'play' AND at >= ?
     GROUP BY 1, 2 ORDER BY plays DESC, MAX(at) DESC LIMIT 10`,
    [since]
  );
}

// Every user with what is known about them, the latest active first.
function getUsage() {
  return all(`
    SELECT u.username, u.created_at, u.terms_version, u.usage_data,
      (SELECT MAX(at) FROM events WHERE user_id = u.id) AS last_seen,
      (SELECT device FROM events WHERE user_id = u.id ORDER BY at DESC, id DESC LIMIT 1) AS device,
      (SELECT COUNT(*) FROM events WHERE user_id = u.id AND type = 'play') AS plays,
      place.details AS place, place.at AS place_at
    FROM users u
    LEFT JOIN events place ON place.id =
      (SELECT id FROM events WHERE user_id = u.id AND type = 'location' ORDER BY at DESC, id DESC LIMIT 1)
    ORDER BY last_seen IS NULL, last_seen DESC, u.created_at
  `);
}

// Locations are left out: the list of people has the latest one.
function getRecentEvents(limit) {
  return all(
    `SELECT u.username, e.type, e.at, e.device, e.details FROM events e JOIN users u ON u.id = e.user_id
     WHERE e.type != 'location' ORDER BY e.at DESC, e.id DESC LIMIT ?`,
    [limit]
  );
}

// ─── Playlist functions ─────────────────────────────────────────────────

function createPlaylist({ id, user_id, name }) {
  run('INSERT INTO playlists (id, user_id, name) VALUES (?, ?, ?)', [id, user_id, name]);
}

function getPlaylists(userId) {
  return all(`
    SELECT p.*, COUNT(ps.song_id) as song_count
    FROM playlists p
    LEFT JOIN playlist_songs ps ON p.id = ps.playlist_id
    WHERE p.user_id = ?
    GROUP BY p.id
    ORDER BY p.created_at DESC
  `, [userId]);
}

function getPlaylistById(id, userId) {
  return one('SELECT * FROM playlists WHERE id = ? AND user_id = ?', [id, userId]);
}

function deletePlaylist(id, userId) {
  db.transaction(() => {
    run('DELETE FROM playlist_songs WHERE playlist_id = ?', [id]);
    run('DELETE FROM playlists WHERE id = ? AND user_id = ?', [id, userId]);
  })();
}

function addSongToPlaylist(playlistId, songId) {
  run('INSERT OR IGNORE INTO playlist_songs (playlist_id, song_id) VALUES (?, ?)', [playlistId, songId]);
}

function removeSongFromPlaylist(playlistId, songId) {
  run('DELETE FROM playlist_songs WHERE playlist_id = ? AND song_id = ?', [playlistId, songId]);
}

function getPlaylistSongs(playlistId) {
  return all(`
    SELECT s.* FROM songs s
    INNER JOIN playlist_songs ps ON s.id = ps.song_id
    WHERE ps.playlist_id = ?
    ORDER BY ps.added_at ASC
  `, [playlistId]);
}

module.exports = {
  initialize,
  // users
  createUser,
  getUserByEmail,
  getUserByUsername,
  getUserById,
  getOldestUser,
  getUserCount,
  getAllUsernames,
  updateUser,
  // songs
  addSong,
  getSongs,
  getSongById,
  deleteSong,
  getSongByYoutubeId,
  getSongByFilename,
  getUnfinishedSongs,
  getBrowserSongs,
  getUsersWithBrowserSongs,
  stopSavingSongs,
  updateSong,
  getSongCount,
  // payments
  addPayment,
  getPaymentById,
  getPaymentByReference,
  getPendingPayments,
  countPaymentsSince,
  settlePayment,
  // search history
  getSearchPlays,
  addSearchPlay,
  deleteSearchPlay,
  // usage
  addEvent,
  deleteEvents,
  deleteEventsBefore,
  getEventTotals,
  getTopSongs,
  getUsage,
  getRecentEvents,
  // migration
  _migrateToAdmin,
  // playlists
  createPlaylist,
  getPlaylists,
  getPlaylistById,
  deletePlaylist,
  addSongToPlaylist,
  removeSongFromPlaylist,
  getPlaylistSongs
};