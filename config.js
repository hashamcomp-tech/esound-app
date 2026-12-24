// Runtime settings for yt-dlp, read from environment variables with an
// optional esound.config.json file next to this one. Environment variables win.
//
//   YTDLP_PATH             Path to the yt-dlp binary.
//                          Default: yt-dlp found on PATH, else the copy bundled
//                          with youtube-dl-exec.
//   YTDLP_COOKIES_BROWSER  Browser to read YouTube cookies from (brave, chrome,
//                          firefox, edge, safari, ... or "brave:Profile 1").
//                          "none" disables. Default: brave on macOS, none elsewhere.
//   YTDLP_COOKIES_FILE     Netscape-format cookies.txt to use instead of a
//                          browser. Handy on headless servers. Default:
//                          cookies.txt in the data folder, if it exists.
//   YTDLP_PLAYER_CLIENTS   YouTube player clients yt-dlp tries, comma-separated.
//                          The default, "default", leaves the choice to yt-dlp.
//   ESOUND_DATA_DIR        Folder for everything that must survive a restart or
//                          a move: esound.db, downloads/ and .jwt-secret.
//                          Default: this folder.
//
// esound.config.json uses the same settings in camelCase:
//   { "ytdlpPath": "...", "cookiesBrowser": "...", "cookiesFile": "...",
//     "playerClients": "..." }
//
// The Pro plan has its own settings, read by pro.js. README.md lists them.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const dataDir = process.env.ESOUND_DATA_DIR || __dirname;
const CONFIG_FILE = path.join(__dirname, 'esound.config.json');

function readConfigFile() {
  if (!fs.existsSync(CONFIG_FILE)) return {};
  try {
    return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  } catch (e) {
    console.warn(`WARNING: could not parse ${CONFIG_FILE}: ${e.message}`);
    return {};
  }
}

const fileConfig = readConfigFile();

function setting(envName, fileKey) {
  const value = process.env[envName] ?? fileConfig[fileKey];
  if (typeof value === 'number') return String(value);
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function findOnPath(binary) {
  const finder = process.platform === 'win32' ? 'where' : 'which';
  try {
    const out = execFileSync(finder, [binary], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const first = out.split(/\r?\n/).find(Boolean);
    return first ? first.trim() : null;
  } catch (e) {
    return null;
  }
}

function resolveYtdlpPath() {
  const configured = setting('YTDLP_PATH', 'ytdlpPath');
  if (configured) return configured;
  const onPath = findOnPath('yt-dlp');
  if (onPath) return onPath;
  // Fall back to the binary youtube-dl-exec downloads on install.
  return require('youtube-dl-exec/src/constants').YOUTUBE_DL_PATH;
}

function resolveCookiesBrowser() {
  const configured = setting('YTDLP_COOKIES_BROWSER', 'cookiesBrowser');
  if (configured) return configured.toLowerCase() === 'none' ? null : configured;
  return process.platform === 'darwin' ? 'brave' : null;
}

const ytdlpPath = resolveYtdlpPath();
const defaultCookiesFile = path.join(dataDir, 'cookies.txt');
const cookiesFile = setting('YTDLP_COOKIES_FILE', 'cookiesFile')
  || (fs.existsSync(defaultCookiesFile) ? defaultCookiesFile : null);
const playerClients = setting('YTDLP_PLAYER_CLIENTS', 'playerClients') || 'default';
const cookiesBrowser = cookiesFile ? null : resolveCookiesBrowser();

// Options shared by every yt-dlp call.
function ytdlpBaseOptions() {
  const opts = {
    noWarnings: true,
    noCheckCertificates: true,
    extractorArgs: `youtube:player_client=${playerClients}`,
    retries: 3
  };
  if (cookiesFile) opts.cookies = cookiesFile;
  else if (cookiesBrowser) opts.cookiesFromBrowser = cookiesBrowser;
  return opts;
}

function ytdlpAvailable() {
  try {
    execFileSync(ytdlpPath, ['--version'], { stdio: 'ignore' });
    return true;
  } catch (e) {
    return false;
  }
}

function describe() {
  const cookies = cookiesFile ? `file ${cookiesFile}` : cookiesBrowser ? `browser ${cookiesBrowser}` : 'none';
  return `yt-dlp: ${ytdlpPath} (cookies: ${cookies})`;
}

module.exports = {
  setting,
  dataDir,
  ytdlpPath,
  cookiesBrowser,
  cookiesFile,
  ytdlpBaseOptions,
  ytdlpAvailable,
  describe,
  youtubedl: require('youtube-dl-exec').create(ytdlpPath)
};
