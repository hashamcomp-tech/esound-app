const express = require('express');
const path = require('path');
const fs = require('fs');
const os = require('os');
const multer = require('multer');
const config = require('./config');
const { youtubedl } = config;
const { execFile } = require('child_process');
const { proxyAudio } = require('./stream-proxy');
const { createHomeFetcher } = require('./home-fetch');
const { createRecommender } = require('./recommendations');
const { createSongSaver, cleanDetails, PLACEHOLDER_TITLE } = require('./song-saver');
const YouTube = require('youtube-sr').default;
const YTMusic = require('ytmusic-api');
const ytmusic = new YTMusic();
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const db = require('./db');
const { createPro, readProSettings } = require('./pro');
const { createAnalytics } = require('./analytics');

const pro = createPro({
  db,
  settings: readProSettings(config.setting),
  onPaid: userId => {
    if (db.getUserById(userId)?.cloud_sync) copyToServer(userId);
  }
});

function copyToServer(userId) {
  saver.copyBrowserSongs(userId).catch(error => console.error('Could not copy songs:', error));
}

const app = express();
const PORT = process.env.PORT || 3000;
const downloadsDir = process.env.ESOUND_DOWNLOADS_DIR || path.join(config.dataDir, 'downloads');
const avatarsDir = process.env.ESOUND_AVATARS_DIR || path.join(config.dataDir, 'avatars');

// ─── Stream URL Cache ─────────────────────────────────────────────────────────
// Resolved YouTube stream URLs are valid for several hours. Caching them by
// video ID avoids re-running yt-dlp (which is slow) on repeat plays of the
// same track. TTL is kept conservative relative to YouTube's actual expiry
// so we never hand out a stale/expired stream URL.
const STREAM_CACHE_TTL_MS = 4 * 60 * 60 * 1000; // 4 hours
const streamUrlCache = new Map(); // videoId -> { data, expiresAt }

const YOUTUBE_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be']);

// Returns the video ID of a YouTube link, or null for anything else. User
// input only reaches yt-dlp as a URL rebuilt from this ID, so it can't smuggle
// in command-line options or point the server at other addresses.
function extractVideoId(url) {
  try {
    const u = new URL(url);
    if (!['http:', 'https:'].includes(u.protocol) || !YOUTUBE_HOSTS.has(u.hostname)) return null;
    const fromPath = u.pathname.match(/^\/(?:shorts|live|embed)\/([^/]+)/);
    const id = u.hostname === 'youtu.be' ? u.pathname.slice(1) : fromPath ? fromPath[1] : u.searchParams.get('v');
    return /^[\w-]{11}$/.test(id || '') ? id : null;
  } catch {
    return null;
  }
}

function watchUrl(videoId) {
  return `https://www.youtube.com/watch?v=${videoId}`;
}

function getCachedStreamInfo(videoId) {
  if (!videoId) return null;
  const entry = streamUrlCache.get(videoId);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt || (entry.data.file && !fs.existsSync(entry.data.file))) {
    forgetStreamInfo(videoId);
    return null;
  }
  return entry.data;
}

function forgetStreamInfo(videoId) {
  const file = streamUrlCache.get(videoId)?.data.file;
  if (file) fs.rmSync(file, { force: true });
  streamUrlCache.delete(videoId);
}

function setCachedStreamInfo(videoId, data) {
  if (!videoId) return;
  if (streamUrlCache.get(videoId)?.data.file !== data.file) forgetStreamInfo(videoId);
  streamUrlCache.set(videoId, { data, expiresAt: Date.now() + STREAM_CACHE_TTL_MS });
}

// Periodically sweep expired entries so the cache doesn't grow unbounded.
setInterval(() => {
  const now = Date.now();
  for (const [videoId, entry] of streamUrlCache.entries()) {
    if (now > entry.expiresAt) forgetStreamInfo(videoId);
  }
}, 30 * 60 * 1000).unref();

// Audio a home computer fetched because YouTube blocked this server. Kept as
// long as a stream link would be.
const homeAudioDir = fs.mkdtempSync(path.join(os.tmpdir(), 'esound-from-home-'));
process.on('exit', () => fs.rmSync(homeAudioDir, { recursive: true, force: true }));

const home = createHomeFetcher({ keyFile: path.join(config.dataDir, '.home-key'), audioDir: homeAudioDir });

// JWT secret. Use JWT_SECRET from the environment if set; otherwise generate a
// random secret on first run and keep it in .jwt-secret (readable only by the
// owner) so tokens survive restarts. There is no hardcoded fallback.
const JWT_SECRET_FILE = path.join(config.dataDir, '.jwt-secret');

function loadJwtSecret() {
  const fromEnv = process.env.JWT_SECRET;
  if (fromEnv) {
    if (fromEnv.length < 32) {
      console.error('JWT_SECRET must be at least 32 characters long.');
      process.exit(1);
    }
    return fromEnv;
  }
  if (fs.existsSync(JWT_SECRET_FILE)) {
    const saved = fs.readFileSync(JWT_SECRET_FILE, 'utf8').trim();
    if (saved.length >= 32) return saved;
  }
  const generated = crypto.randomBytes(48).toString('hex');
  fs.writeFileSync(JWT_SECRET_FILE, generated + '\n', { mode: 0o600 });
  console.log(`Generated a new JWT secret in ${JWT_SECRET_FILE}`);
  return generated;
}

const JWT_SECRET = loadJwtSecret();

// An <audio> element can't send the login header, so /api/stream-url hands out
// a short-lived ticket for one video. Tickets are signed with their own key so
// they can never be used as a login token.
const STREAM_TICKET_SECRET = crypto.createHmac('sha256', JWT_SECRET).update('stream-ticket').digest('hex');

function streamPath(videoId) {
  const ticket = jwt.sign({ videoId }, STREAM_TICKET_SECRET, { expiresIn: '6h' });
  return `/api/stream/${videoId}?ticket=${ticket}`;
}

// Ensure downloads directory exists
if (!fs.existsSync(downloadsDir)) {
  fs.mkdirSync(downloadsDir, { recursive: true });
}
if (!fs.existsSync(avatarsDir)) {
  fs.mkdirSync(avatarsDir, { recursive: true });
}

const publicDir = path.join(__dirname, 'public');

// Adds a version to the address of each script and stylesheet, which changes
// with the file. Cloudflare tells browsers to keep these files for hours, so
// after an update they would otherwise run the new page with old scripts.
function renderIndex() {
  const html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
  return html.replace(/(src|href)="([\w-]+\.(?:js|css))"/g, (match, attribute, file) => {
    const hash = crypto.createHash('sha256').update(fs.readFileSync(path.join(publicDir, file))).digest('hex');
    return `${attribute}="${file}?v=${hash.slice(0, 10)}"`;
  });
}

// Middleware
app.use(express.json());
app.get(['/', '/index.html'], (req, res) => {
  res.set('Cache-Control', 'no-cache').type('html').send(renderIndex());
});
app.use(express.static(publicDir));
// A song the server has no copy of yet, straight from YouTube. It has its own
// address because the two files differ: a player that is part-way through one
// must not be handed pieces of the other.
app.get('/audio/live/:filename', async (req, res) => {
  const song = db.getSongByFilename(req.params.filename);
  if (!song || !song.youtube_id) return res.status(404).json({ error: 'Song not found' });
  await relayAudio(song.youtube_id, req, res);
});

// "private" stops shared caches, such as Cloudflare's, from keeping the songs.
app.use('/audio', express.static(downloadsDir, {
  setHeaders: res => res.setHeader('Cache-Control', 'private, max-age=0')
}));
// Profile photos. The file name changes whenever the photo does, so it is safe
// for a browser to keep each one.
app.use('/avatars', express.static(avatarsDir, {
  setHeaders: res => res.setHeader('Cache-Control', 'private, max-age=86400')
}));

// CORS: the web app is served from this same server, so it needs no CORS
// headers. Other origins are only allowed if listed in ALLOWED_ORIGINS
// (comma-separated, e.g. "https://music.example.com,http://localhost:5173").
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map(o => o.trim().replace(/\/$/, ''))
  .filter(Boolean);

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    res.header('Access-Control-Allow-Origin', origin);
    res.header('Vary', 'Origin');
    res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
  }
  next();
});

// Configure Multer
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, downloadsDir);
  },
  filename: function (req, file, cb) {
    // Always generate the id on the server. Never build a file path from
    // client input: it allowed path traversal ("../../x") and overwriting
    // another user's file by sending their song id.
    const id = crypto.randomUUID();
    req.generatedId = id;
    cb(null, `${id}.mp3`);
  }
});
const upload = multer({ storage: storage });

// ─── Auth Middleware ───────────────────────────────────────────────────────────

function requireAuth(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1]; // Bearer <token>

  if (!token) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  try {
    const user = jwt.verify(token, JWT_SECRET);
    req.user = user;
    next();
  } catch (e) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

const analytics = createAnalytics({ db, requireAuth, ownerName: config.setting('ESOUND_OWNER', 'owner') });
app.use('/api', analytics.router);

// Where a newly saved song goes: 'saving' for a copy on the server, or
// 'browser' for accounts whose songs the server doesn't store, because they
// need Pro for that or turned cloud sync off.
function newSongStatus(userId) {
  const user = db.getUserById(userId);
  return !user || (pro.keepsCopies(user) && user.cloud_sync) ? 'saving' : 'browser';
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function formatDuration(ms) {
  if (!ms) return '0:00';
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
}

// ─── Auth Routes ──────────────────────────────────────────────────────────────

app.post('/api/auth/signup', async (req, res) => {
  const { username, email, password } = req.body;

  if (!username || !email || !password) {
    return res.status(400).json({ error: 'Username, email, and password are required' });
  }
  if (password.length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters' });
  }

  try {
    // Check username taken
    if (db.getUserByUsername(username)) {
      return res.status(409).json({ error: 'Username already taken' });
    }
    // Check email taken
    if (email && db.getUserByEmail(email)) {
      return res.status(409).json({ error: 'Email already registered' });
    }

    const id = crypto.randomUUID();
    const password_hash = await bcrypt.hash(password, 10);
    db.createUser({ id, username, email: email || null, password_hash });
    // The Android app doesn't ask yet, so its users are asked on the website
    if (req.body.acceptTerms === true) analytics.agree(id);
    analytics.record(req, id, 'signup');

    const token = jwt.sign({ id, username }, JWT_SECRET, { expiresIn: '30d' });
    res.json({ token, user: { id, username, email: email || null, avatar: null } });
  } catch (error) {
    console.error('Signup error:', error);
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/auth/login', async (req, res) => {
  const { username, password } = req.body;

  if (!username || !password) {
    return res.status(400).json({ error: 'Email/username and password are required' });
  }

  try {
    // Accept either email or username
    const isEmail = username.includes('@');
    const user = isEmail ? db.getUserByEmail(username) : db.getUserByUsername(username);
    if (!user) {
      return res.status(401).json({ error: 'Invalid email/username or password' });
    }

    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) {
      return res.status(401).json({ error: 'Invalid email/username or password' });
    }

    analytics.record(req, user.id, 'signin');
    const token = jwt.sign({ id: user.id, username: user.username }, JWT_SECRET, { expiresIn: '30d' });
    res.json({ token, user: { id: user.id, username: user.username, email: user.email, avatar: avatarUrl(user.avatar) } });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/auth/me', requireAuth, (req, res) => {
  const user = db.getUserById(req.user.id);
  if (!user) return res.status(404).json({ error: 'User not found' });
  res.json({ id: user.id, username: user.username, email: user.email, avatar: avatarUrl(user.avatar) });
});

// ─── Profile photo ─────────────────────────────────────────────────────────────

// Where a profile photo is served, or null for an account that has none.
function avatarUrl(filename) {
  return filename ? `/avatars/${filename}` : null;
}

const IMAGE_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };

// Photos are kept in memory, not written straight to disk, so an image that is
// too large or of the wrong type never lands in the avatars folder.
const uploadPhoto = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => cb(null, Object.hasOwn(IMAGE_TYPES, file.mimetype))
}).single('photo');

function removeAvatarFile(filename) {
  if (filename) fs.rm(path.join(avatarsDir, filename), { force: true }, () => {});
}

app.post('/api/profile/photo', requireAuth, (req, res) => {
  uploadPhoto(req, res, (err) => {
    if (err) return res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: 'That photo is too large. The most is 5 MB.' });
    if (!req.file) return res.status(400).json({ error: 'Choose a photo that is a JPEG, PNG, WebP or GIF image.' });
    const user = db.getUserById(req.user.id);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const filename = `${crypto.randomUUID()}.${IMAGE_TYPES[req.file.mimetype]}`;
    try {
      fs.writeFileSync(path.join(avatarsDir, filename), req.file.buffer);
    } catch (error) {
      console.error('Could not save a profile photo:', error);
      return res.status(500).json({ error: 'Could not save that photo. Please try again.' });
    }
    removeAvatarFile(user.avatar); // The old one, now replaced
    db.updateUser(user.id, { avatar: filename });
    res.json({ avatar: avatarUrl(filename) });
  });
});

app.delete('/api/profile/photo', requireAuth, (req, res) => {
  const user = db.getUserById(req.user.id);
  if (!user) return res.status(404).json({ error: 'User not found' });
  removeAvatarFile(user.avatar);
  db.updateUser(user.id, { avatar: null });
  res.json({ avatar: null });
});

// ─── Settings ─────────────────────────────────────────────────────────────────

// cloudSync says whether songs this user saves are copied to the server.
// Without cloudSyncAvailable they need Pro first.
function describeSettings(user) {
  const cloudSyncAvailable = pro.keepsCopies(user);
  return { cloudSync: cloudSyncAvailable && Boolean(user.cloud_sync), cloudSyncAvailable };
}

app.get('/api/settings', requireAuth, (req, res) => {
  const user = db.getUserById(req.user.id);
  if (!user) return res.status(404).json({ error: 'User not found' });
  res.json(describeSettings(user));
});

app.put('/api/settings', requireAuth, (req, res) => {
  const user = db.getUserById(req.user.id);
  if (!user) return res.status(404).json({ error: 'User not found' });
  const { cloudSync } = req.body;
  if (typeof cloudSync !== 'boolean') return res.status(400).json({ error: 'cloudSync must be true or false' });
  if (cloudSync && !pro.keepsCopies(user)) return res.status(402).json({ error: 'Cloud sync needs Pro' });

  db.updateUser(user.id, { cloud_sync: cloudSync ? 1 : 0 });
  // Songs the server already has stay there. Turning it on also copies the
  // ones saved while it was off.
  if (cloudSync) copyToServer(user.id);
  else db.stopSavingSongs(user.id);
  res.json(describeSettings(db.getUserById(user.id)));
});

// ─── Pro plan ─────────────────────────────────────────────────────────────────

app.get('/api/pro', requireAuth, (req, res) => {
  const user = db.getUserById(req.user.id);
  if (!user) return res.status(404).json({ error: 'User not found' });
  res.json(pro.describe(user));
});

app.post('/api/pro/checkout', requireAuth, (req, res) => {
  const user = db.getUserById(req.user.id);
  if (!user) return res.status(404).json({ error: 'User not found' });
  try {
    res.json(pro.startCheckout(user, req.body.method));
  } catch (error) {
    if (!error.status) console.error('Checkout error:', error);
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Could not start the payment' });
  }
});

app.get('/api/payments/:id', requireAuth, (req, res) => {
  const payment = db.getPaymentById(req.params.id, req.user.id);
  if (!payment) return res.status(404).json({ error: 'Payment not found' });
  const { id, status, message } = payment;
  res.json({ id, status, message });
});

// The payment page sends the customer's browser here with the signed result.
// There is no login header on this request, so only the signature counts.
app.post('/api/payments/:method/return', express.urlencoded({ extended: false }), (req, res) => {
  let payment = null;
  try {
    payment = pro.handleReturn(req.params.method, req.body);
  } catch (error) {
    console.error('Payment return error:', error);
  }
  if (!payment) console.warn(`Ignored a ${req.params.method} payment result that could not be verified`);
  res.redirect(303, payment ? `/?payment=${payment.id}` : '/?payment=unknown');
});

// ─── Song Routes (all require auth) ──────────────────────────────────────────

app.get('/api/songs', requireAuth, (req, res) => {
  const sort = req.query.sort || 'recent';
  const q = req.query.q || '';

  try {
    const songs = db.getSongs(req.user.id, sort, q);
    res.json({ songs, count: songs.length });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

const saver = createSongSaver({
  db,
  downloadsDir,
  getDetails: async videoId => (await resolveStream(videoId)).info,
  download: async (videoId, output) => {
    let file = getCachedStreamInfo(videoId)?.file;
    if (!file) {
      try {
        return await youtubedl(watchUrl(videoId), {
          extractAudio: true,
          audioFormat: 'mp3',
          output,
          ...config.ytdlpBaseOptions()
        });
      } catch (error) {
        ({ file } = await fetchFromHome(videoId, error));
      }
    }
    await convertToMp3(file, output.replace('%(ext)s', 'mp3'));
  }
});

function convertToMp3(input, output) {
  return new Promise((resolve, reject) => {
    const args = ['-nostdin', '-v', 'error', '-y', '-i', input, '-vn', '-c:a', 'libmp3lame', '-q:a', '5', output];
    execFile('ffmpeg', args, error => (error ? reject(error) : resolve()));
  });
}

app.use('/api/home', home.router);

app.post('/api/download', requireAuth, (req, res) => {
  const videoId = extractVideoId(req.body.url);
  if (!videoId) {
    return res.status(400).json({ error: 'Invalid YouTube URL' });
  }

  try {
    const existing = db.getSongByYoutubeId(videoId, req.user.id);
    if (existing) {
      const song = existing.status === 'failed' ? saver.retry(existing, newSongStatus(req.user.id)) : existing;
      return res.json({ song, alreadyExists: true });
    }

    // Answers at once. The browser gets the audio through /audio/live, while
    // the server makes its own copy, or none for a free account.
    const id = crypto.randomUUID();
    const details = cleanDetails(req.body);
    db.addSong({
      ...details,
      id,
      user_id: req.user.id,
      title: details.title || PLACEHOLDER_TITLE,
      filename: `${id}.mp3`,
      youtube_id: videoId,
      status: newSongStatus(req.user.id)
    });
    const song = db.getSongById(id, req.user.id);
    saver.start(song);
    analytics.record(req, req.user.id, 'save', { title: details.title, artist: details.artist });
    res.json({ song });
  } catch (error) {
    console.error('Download error:', error);
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/songs/:id/retry', requireAuth, (req, res) => {
  const song = db.getSongById(req.params.id, req.user.id);
  if (!song) return res.status(404).json({ error: 'Song not found' });
  res.json({ song: song.status === 'failed' ? saver.retry(song, newSongStatus(req.user.id)) : song });
});

app.delete('/api/songs/:id', requireAuth, (req, res) => {
  const { id } = req.params;

  try {
    const song = db.deleteSong(id, req.user.id);
    if (song) {
      const filePath = path.join(downloadsDir, song.filename);
      try {
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      } catch (fsError) {
        console.error('Error deleting file:', fsError);
      }
    }
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/search', requireAuth, async (req, res) => {
  const q = req.query.q;
  const source = req.query.source || 'ytmusic';

  if (!q) return res.json({ results: [] });
  analytics.record(req, req.user.id, 'search', { query: String(q).slice(0, 200) });

  try {
    let results = [];

    if (source === 'yt') {
      const searchResults = await YouTube.search(q, { limit: 12, type: 'video' });
      results = searchResults.map(v => ({
        id: v.id,
        title: v.title,
        channel: v.channel?.name,
        duration: formatDuration(v.duration),
        durationSeconds: v.duration ? Math.floor(v.duration / 1000) : 0,
        thumbnail: v.thumbnail?.url,
        url: v.url,
        views: v.views
      }));
    } else {
      await ensureYtmusic();
      const searchResults = await ytmusic.searchSongs(q);
      results = searchResults.slice(0, 12).map(v => {
        const bestThumbnail = v.thumbnails && v.thumbnails.length > 0
          ? v.thumbnails.sort((a, b) => b.width - a.width)[0].url
          : null;
        return {
          id: v.videoId,
          title: v.name,
          channel: v.artist ? v.artist.name : 'Unknown Artist',
          duration: formatDuration(v.duration * 1000),
          durationSeconds: v.duration || 0,
          thumbnail: bestThumbnail,
          url: `https://youtube.com/watch?v=${v.videoId}`,
          views: 0
        };
      });
    }

    res.json({ results });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Songs the user played from a search, in the same shape as search results.
function sendSearchHistory(req, res) {
  const items = db.getSearchPlays(req.user.id).map(play => ({
    id: play.video_id,
    title: play.title,
    channel: play.artist || 'YouTube',
    durationSeconds: play.duration,
    thumbnail: play.thumbnail
  }));
  res.json({ items });
}

app.get('/api/search-history', requireAuth, sendSearchHistory);

app.post('/api/search-history', requireAuth, (req, res) => {
  const { videoId } = req.body;
  const details = cleanDetails(req.body);
  if (!/^[\w-]{11}$/.test(String(videoId || ''))) return res.status(400).json({ error: 'Invalid video ID' });
  if (!details.title) return res.status(400).json({ error: 'Title required' });
  db.addSearchPlay({ ...details, user_id: req.user.id, video_id: String(videoId), played_at: Date.now() });
  sendSearchHistory(req, res);
});

app.delete('/api/search-history/:videoId', requireAuth, (req, res) => {
  db.deleteSearchPlay(req.params.videoId, req.user.id);
  sendSearchHistory(req, res);
});

const { recommend, upNext } = createRecommender({
  getUpNexts: async (videoId) => {
    await ensureYtmusic();
    return ytmusic.getUpNexts(videoId);
  }
});

app.get('/api/recommendations', requireAuth, async (req, res) => {
  try {
    const songs = db.getSongs(req.user.id, 'recent');
    const groups = await recommend(req.user.id, songs, { refresh: req.query.refresh === 'true' });
    res.json({ groups });
  } catch (error) {
    console.error('Recommendations error:', error);
    res.status(502).json({ error: 'Could not get recommendations from YouTube Music' });
  }
});

// What to play after a YouTube song, so For You and Discover keep going.
app.get('/api/up-next', requireAuth, async (req, res) => {
  const { videoId } = req.query;
  if (!/^[\w-]{11}$/.test(String(videoId || ''))) return res.status(400).json({ error: 'Invalid video ID' });
  try {
    res.json({ items: await upNext(videoId) });
  } catch (error) {
    console.error('Up next error:', error);
    res.status(502).json({ error: 'Could not get recommendations from YouTube Music' });
  }
});

// Looks up where YouTube serves a video's audio, reusing recent answers and
// sharing a lookup that is already under way.
const lookups = new Map(); // videoId -> promise of info

async function resolveStream(videoId, forceRefresh = false) {
  if (!forceRefresh) {
    const cached = getCachedStreamInfo(videoId);
    if (cached) return { info: cached, cached: true };
  }
  if (!lookups.has(videoId)) {
    lookups.set(videoId, lookUpStream(videoId).finally(() => lookups.delete(videoId)));
  }
  return { info: await lookups.get(videoId), cached: false };
}

async function lookUpStream(videoId) {
  let raw;
  try {
    raw = await youtubedl(watchUrl(videoId), {
      dumpSingleJson: true,
      // Phones play AAC (m4a) more reliably than YouTube's usual Opus in WebM
      format: 'bestaudio[ext=m4a]/bestaudio[acodec!=none]/bestaudio/best',
      ...config.ytdlpBaseOptions()
    });
  } catch (error) {
    return fetchFromHome(videoId, error);
  }

  // Video here (vcodec other than "none") may pause when a phone locks
  console.log(`Streaming ${videoId}: format ${raw.format_id} (${raw.ext}, video ${raw.vcodec})`);

  const info = {
    sourceUrl: raw.url,
    headers: raw.http_headers || {},
    title: raw.title,
    artist: raw.uploader || raw.channel || 'Unknown Artist',
    duration: raw.duration,
    thumbnail: raw.thumbnail
  };
  setCachedStreamInfo(videoId, info);
  return info;
}

// The second choice, once this server failed to get a song itself. Resolves to
// info with a file in place of a sourceUrl. Throws the server's own error if no
// home computer is set up.
async function fetchFromHome(videoId, error) {
  if (!home.enabled()) throw error;
  console.log(`Asking the home computer for ${videoId}: ${String(error.message).split('\n').find(line => line.includes('ERROR')) || error.message}`);
  const { file, type, ...details } = await home.fetchSong(videoId);
  const info = { file, type, ...cleanDetails(details) };
  setCachedStreamInfo(videoId, info);
  return info;
}

app.get('/api/stream-url', requireAuth, async (req, res) => {
  if (!req.query.url) return res.status(400).json({ error: 'URL required' });
  const videoId = extractVideoId(req.query.url);
  if (!videoId) return res.status(400).json({ error: 'Invalid YouTube URL' });

  try {
    const { info, cached } = await resolveStream(videoId, req.query.refresh === 'true');
    const { title, artist, duration, thumbnail } = info;
    res.json({ streamUrl: streamPath(videoId), title, artist, duration, thumbnail, ...(cached && { cached }) });
  } catch (error) {
    console.error('Stream URL error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Resolves to true once a response has been sent, or false if YouTube refused.
function sendAudio(info, req, res) {
  if (!info.file) return proxyAudio(info, req, res);
  return new Promise((resolve, reject) => {
    res.type(info.type);
    res.sendFile(info.file, { cacheControl: false, headers: { 'Cache-Control': 'no-store' } }, error => {
      if (error && !res.headersSent) reject(error);
      else resolve(true); // Or the listener has gone
    });
  });
}

// Sends a video's audio from YouTube to the client.
async function relayAudio(videoId, req, res) {
  try {
    const { info, cached } = await resolveStream(videoId);
    if (await sendAudio(info, req, res)) return;
    // YouTube refused the link. If it was a saved one, look up a new one.
    if (cached) {
      const fresh = await resolveStream(videoId, true);
      if (await sendAudio(fresh.info, req, res)) return;
    }
    forgetStreamInfo(videoId);
    if (home.enabled()) {
      const fetched = await fetchFromHome(videoId, new Error('YouTube refused to send the audio'));
      if (await sendAudio(fetched, req, res)) return;
    }
    res.status(502).json({ error: 'YouTube refused to send this audio' });
  } catch (error) {
    console.error('Stream error:', error);
    if (res.headersSent) res.destroy();
    else res.status(502).json({ error: 'Could not stream this audio' });
  }
}

// Relays a preview's audio. YouTube ties its audio links to the address that
// asked for them, so a phone can't use a link looked up by a remote server.
app.get('/api/stream/:videoId', async (req, res) => {
  const { videoId } = req.params;
  try {
    const ticket = jwt.verify(String(req.query.ticket || ''), STREAM_TICKET_SECRET);
    if (ticket.videoId !== videoId) throw new Error('Ticket is for another video');
  } catch {
    return res.status(401).json({ error: 'Invalid or expired stream ticket' });
  }

  await relayAudio(videoId, req, res);
});

// An uploaded file can only be kept on the server, so it needs cloud sync
function requireServerCopies(req, res, next) {
  const user = db.getUserById(req.user.id);
  if (user && !pro.keepsCopies(user)) return res.status(402).json({ error: 'Uploading songs needs Pro' });
  if (user && !user.cloud_sync) return res.status(409).json({ error: 'Turn on cloud sync in Settings to upload songs' });
  next();
}

app.post('/api/upload', requireAuth, requireServerCopies, upload.single('audio'), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'No audio file uploaded' });
  }

  try {
    const id = req.generatedId;
    const { title, artist, duration, thumbnail, youtubeId } = req.body;

    const newSong = {
      id,
      user_id: req.user.id,
      title: title || 'Unknown Title',
      artist: artist || 'Unknown Artist',
      duration: duration ? parseFloat(duration) : 0,
      filename: `${id}.mp3`,
      thumbnail: thumbnail || null,
      youtube_id: youtubeId || null,
      filesize: req.file.size
    };

    db.addSong(newSong);
    const savedSong = db.getSongById(id, req.user.id);
    res.json({ song: savedSong || newSong });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ─── Playlist Routes ──────────────────────────────────────────────────────────

app.get('/api/playlists', requireAuth, (req, res) => {
  try {
    const playlists = db.getPlaylists(req.user.id);
    res.json({ playlists });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/playlists', requireAuth, (req, res) => {
  const { name } = req.body;
  if (!name || !name.trim()) return res.status(400).json({ error: 'Playlist name is required' });
  try {
    const id = crypto.randomUUID();
    db.createPlaylist({ id, user_id: req.user.id, name: name.trim() });
    res.json({ playlist: { id, user_id: req.user.id, name: name.trim(), song_count: 0 } });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.delete('/api/playlists/:id', requireAuth, (req, res) => {
  try {
    const playlist = db.getPlaylistById(req.params.id, req.user.id);
    if (!playlist) return res.status(404).json({ error: 'Playlist not found' });
    db.deletePlaylist(req.params.id, req.user.id);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/playlists/:id/songs', requireAuth, (req, res) => {
  try {
    const playlist = db.getPlaylistById(req.params.id, req.user.id);
    if (!playlist) return res.status(404).json({ error: 'Playlist not found' });
    const songs = db.getPlaylistSongs(req.params.id);
    res.json({ playlist, songs });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/playlists/:id/songs', requireAuth, (req, res) => {
  const { songId } = req.body;
  if (!songId) return res.status(400).json({ error: 'songId is required' });
  try {
    const playlist = db.getPlaylistById(req.params.id, req.user.id);
    if (!playlist) return res.status(404).json({ error: 'Playlist not found' });
    const song = db.getSongById(songId, req.user.id);
    if (!song) return res.status(404).json({ error: 'Song not found' });
    db.addSongToPlaylist(req.params.id, songId);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.delete('/api/playlists/:id/songs/:songId', requireAuth, (req, res) => {
  try {
    const playlist = db.getPlaylistById(req.params.id, req.user.id);
    if (!playlist) return res.status(404).json({ error: 'Playlist not found' });
    db.removeSongFromPlaylist(req.params.id, req.params.songId);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/status', (req, res) => {
  try {
    res.json({
      status: 'ok',
      songCount: db.getSongCount(),
      userCount: db.getUserCount(),
      version: '1.0.0'
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/users', requireAuth, (req, res) => {
  try {
    res.json({ users: db.getAllUsernames() });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ─── Start server ─────────────────────────────────────────────────────────────

// Connects to YouTube Music on first use. Your library must keep working when
// YouTube is unreachable or blocks this server, so a failure here only affects
// search, and the next search tries again.
let ytmusicReady = null;

function ensureYtmusic() {
  if (!ytmusicReady) {
    ytmusicReady = ytmusic.initialize().then(() => {
      console.log('YouTube Music API initialized.');
    }).catch(err => {
      ytmusicReady = null;
      throw err;
    });
  }
  return ytmusicReady;
}

async function main() {
  ensureYtmusic().catch(err => {
    console.warn(`WARNING: YouTube Music is unreachable, search will retry: ${err.message}`);
  });

  await db.initialize();
  console.log('Database initialized.');

  // Migrate existing songs to admin user if no users exist yet
  const userCount = db.getUserCount();
  if (userCount === 0) {
    // Use ADMIN_PASSWORD if set; otherwise generate a random one and print it
    // once. There is no default password.
    const fromEnv = process.env.ADMIN_PASSWORD;
    if (fromEnv && fromEnv.length < 8) {
      throw new Error('ADMIN_PASSWORD must be at least 8 characters long.');
    }
    const adminPassword = fromEnv || crypto.randomBytes(12).toString('base64url');
    const adminId = crypto.randomUUID();
    const password_hash = await bcrypt.hash(adminPassword, 10);
    db.createUser({ id: adminId, username: 'admin', email: null, password_hash });
    db._migrateToAdmin(adminId);
    console.log('========================================');
    console.log('  Admin account created!');
    console.log('  Username: admin');
    if (fromEnv) {
      console.log('  Password: (from ADMIN_PASSWORD)');
    } else {
      console.log(`  Password: ${adminPassword}`);
      console.log('  This is shown only once. Save it now.');
    }
    console.log('========================================');
  }

  // Finish songs that were still being saved when the server last stopped
  for (const user of db.getUsersWithBrowserSongs()) {
    // Pro that was given in the settings instead of paid for
    if (pro.isPro(user) && user.cloud_sync) db.getBrowserSongs(user.id).forEach(song => db.updateSong(song.id, { status: 'saving' }));
  }
  saver.resume(db.getUnfinishedSongs(PLACEHOLDER_TITLE)).catch(error => console.error('Could not finish saving songs:', error));

  analytics.removeOld();
  setInterval(analytics.removeOld, 24 * 60 * 60 * 1000).unref();

  // Payments whose customer never came back from the payment page
  if (pro.ready) {
    const check = () => pro.checkPending().catch(error => console.error('Payment check failed:', error));
    check();
    setInterval(check, 10 * 60 * 1000).unref();
  }

  const server = app.listen(PORT, () => {
    let lanIp = 'localhost';
    const interfaces = os.networkInterfaces();

    for (const name of Object.keys(interfaces)) {
      for (const iface of interfaces[name]) {
        if (iface.family === 'IPv4' && !iface.internal) {
          lanIp = iface.address;
          break;
        }
      }
    }

    console.log(`Server running at http://localhost:${PORT} and http://${lanIp}:${PORT}`);

    console.log(config.describe());
    console.log(pro.status());
    if (!config.ytdlpAvailable()) {
      console.warn(`\nWARNING: yt-dlp could not be run from ${config.ytdlpPath}. Set YTDLP_PATH to its location.\n`);
    }
  });

  // Containers are stopped with SIGTERM, which Node ignores as process 1.
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.once(signal, () => {
      server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 5000).unref();
    });
  }
}

// Only start listening when run directly (`node server.js`), so tests can
// import the app without opening a port or calling out to YouTube.
if (require.main === module) {
  main().catch(err => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}

module.exports = app;