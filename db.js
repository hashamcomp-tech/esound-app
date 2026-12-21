const initSqlJs = require('sql.js');
const fs = require('fs');
const path = require('path');

const DB_PATH = process.env.ESOUND_DB_PATH || path.join(__dirname, 'esound.db');

let db = null;

// Initialize the database (must be called before using any other function)
async function initialize() {
  const SQL = await initSqlJs();

  // Load existing database or create a new one
  if (fs.existsSync(DB_PATH)) {
    const fileBuffer = fs.readFileSync(DB_PATH);
    db = new SQL.Database(fileBuffer);
  } else {
    db = new SQL.Database();
  }

  db.run('PRAGMA journal_mode = WAL');

  // Users table
  db.run(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      email TEXT UNIQUE,
      password_hash TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Songs table — add user_id column if it doesn't exist yet (migration)
  db.run(`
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
  try {
    db.run('ALTER TABLE songs ADD COLUMN user_id TEXT');
  } catch (e) {
    // Column already exists — that's fine
  }

  // Migration: drop old UNIQUE constraint on youtube_id (it's now per-user)
  // sql.js doesn't support DROP CONSTRAINT, so we recreate songs if needed
  // This is safe — we only do it if the old unique index exists
  try { db.run('DROP INDEX IF EXISTS sqlite_autoindex_songs_2'); } catch (e) { /* ignore */ }

  // Playlists
  db.run(`
    CREATE TABLE IF NOT EXISTS playlists (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS playlist_songs (
      playlist_id TEXT NOT NULL,
      song_id TEXT NOT NULL,
      added_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (playlist_id, song_id)
    )
  `);

  save();
  return db;
}

// Persist the database to disk
function save() {
  if (!db) return;
  const data = db.export();
  const buffer = Buffer.from(data);
  fs.writeFileSync(DB_PATH, buffer);
}

// ─── User functions ───────────────────────────────────────────────────────────

function createUser({ id, username, email, password_hash }) {
  db.run(
    `INSERT INTO users (id, username, email, password_hash) VALUES (?, ?, ?, ?)`,
    [id, username, email || null, password_hash]
  );
  save();
}

function getUserByEmail(email) {
  const stmt = db.prepare('SELECT * FROM users WHERE email = ?');
  stmt.bind([email]);
  let result = null;
  if (stmt.step()) result = stmt.getAsObject();
  stmt.free();
  return result;
}

function getUserByUsername(username) {
  const stmt = db.prepare('SELECT * FROM users WHERE username = ?');
  stmt.bind([username]);
  let result = null;
  if (stmt.step()) result = stmt.getAsObject();
  stmt.free();
  return result;
}

function getUserById(id) {
  const stmt = db.prepare('SELECT * FROM users WHERE id = ?');
  stmt.bind([id]);
  let result = null;
  if (stmt.step()) result = stmt.getAsObject();
  stmt.free();
  return result;
}

function getUserCount() {
  const stmt = db.prepare('SELECT COUNT(*) as count FROM users');
  stmt.step();
  const result = stmt.getAsObject();
  stmt.free();
  return result.count;
}

function getAllUsernames() {
  const stmt = db.prepare('SELECT username FROM users ORDER BY username COLLATE NOCASE');
  const usernames = [];
  while (stmt.step()) {
    usernames.push(stmt.getAsObject().username);
  }
  stmt.free();
  return usernames;
}

function updateUser(id, fields) {
  const allowed = ['username', 'email', 'password_hash'];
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
  db.run(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, values);
  save();
}

// ─── Song functions (all scoped by user_id) ───────────────────────────────────

function addSong({ id, user_id, title, artist, duration, filename, thumbnail, youtube_id, filesize }) {
  db.run(
    `INSERT OR IGNORE INTO songs (id, user_id, title, artist, duration, filename, thumbnail, youtube_id, filesize)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      user_id || null,
      title,
      artist || 'Unknown Artist',
      duration || 0,
      filename,
      thumbnail || null,
      youtube_id || null,
      filesize || 0
    ]
  );
  save();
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

  const stmt = db.prepare(query);
  stmt.bind(params);

  const results = [];
  while (stmt.step()) {
    results.push(stmt.getAsObject());
  }
  stmt.free();
  return results;
}

function getSongById(id, userId) {
  const stmt = db.prepare('SELECT * FROM songs WHERE id = ? AND user_id = ?');
  stmt.bind([id, userId]);
  let result = null;
  if (stmt.step()) result = stmt.getAsObject();
  stmt.free();
  return result;
}

function deleteSong(id, userId) {
  const song = getSongById(id, userId);
  if (song) {
    db.run('DELETE FROM songs WHERE id = ? AND user_id = ?', [id, userId]);
    save();
  }
  return song;
}

function getSongByYoutubeId(ytId, userId) {
  if (!ytId) return null;
  const stmt = db.prepare('SELECT * FROM songs WHERE youtube_id = ? AND user_id = ?');
  stmt.bind([ytId, userId]);
  let result = null;
  if (stmt.step()) result = stmt.getAsObject();
  stmt.free();
  return result;
}

function getSongCount(userId) {
  if (userId) {
    const stmt = db.prepare('SELECT COUNT(*) as count FROM songs WHERE user_id = ?');
    stmt.bind([userId]);
    stmt.step();
    const result = stmt.getAsObject();
    stmt.free();
    return result.count;
  }
  const stmt = db.prepare('SELECT COUNT(*) as count FROM songs');
  stmt.step();
  const result = stmt.getAsObject();
  stmt.free();
  return result.count;
}

function _migrateToAdmin(adminId) {
  db.run('UPDATE songs SET user_id = ? WHERE user_id IS NULL', [adminId]);
  save();
}

// ─── Playlist functions ─────────────────────────────────────────────────

function createPlaylist({ id, user_id, name }) {
  db.run('INSERT INTO playlists (id, user_id, name) VALUES (?, ?, ?)', [id, user_id, name]);
  save();
}

function getPlaylists(userId) {
  const stmt = db.prepare(`
    SELECT p.*, COUNT(ps.song_id) as song_count
    FROM playlists p
    LEFT JOIN playlist_songs ps ON p.id = ps.playlist_id
    WHERE p.user_id = ?
    GROUP BY p.id
    ORDER BY p.created_at DESC
  `);
  stmt.bind([userId]);
  const results = [];
  while (stmt.step()) results.push(stmt.getAsObject());
  stmt.free();
  return results;
}

function getPlaylistById(id, userId) {
  const stmt = db.prepare('SELECT * FROM playlists WHERE id = ? AND user_id = ?');
  stmt.bind([id, userId]);
  let result = null;
  if (stmt.step()) result = stmt.getAsObject();
  stmt.free();
  return result;
}

function deletePlaylist(id, userId) {
  db.run('DELETE FROM playlist_songs WHERE playlist_id = ?', [id]);
  db.run('DELETE FROM playlists WHERE id = ? AND user_id = ?', [id, userId]);
  save();
}

function addSongToPlaylist(playlistId, songId) {
  db.run('INSERT OR IGNORE INTO playlist_songs (playlist_id, song_id) VALUES (?, ?)', [playlistId, songId]);
  save();
}

function removeSongFromPlaylist(playlistId, songId) {
  db.run('DELETE FROM playlist_songs WHERE playlist_id = ? AND song_id = ?', [playlistId, songId]);
  save();
}

function getPlaylistSongs(playlistId) {
  const stmt = db.prepare(`
    SELECT s.* FROM songs s
    INNER JOIN playlist_songs ps ON s.id = ps.song_id
    WHERE ps.playlist_id = ?
    ORDER BY ps.added_at ASC
  `);
  stmt.bind([playlistId]);
  const results = [];
  while (stmt.step()) results.push(stmt.getAsObject());
  stmt.free();
  return results;
}

module.exports = {
  initialize,
  // users
  createUser,
  getUserByEmail,
  getUserByUsername,
  getUserById,
  getUserCount,
  getAllUsernames,
  updateUser,
  // songs
  addSong,
  getSongs,
  getSongById,
  deleteSong,
  getSongByYoutubeId,
  getSongCount,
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