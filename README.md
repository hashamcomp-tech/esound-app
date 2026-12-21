# eSound

A self-hosted personal music player and YouTube audio scraper built with Node.js, Express, SQLite (`better-sqlite3`), and a Progressive Web App (PWA) frontend.

## Features

- **Search & Stream:** Search YouTube and YouTube Music and stream audio on demand.
- **Download & Library:** Save tracks locally via `yt-dlp` into `downloads/` with metadata stored in SQLite (`esound.db`).
- **Playlists & Library Search:** Create and manage playlists, and filter/sort your library.
- **Offline PWA Support:** Service Worker (`public/sw.js`) and IndexedDB caching for offline library browsing, playlist playback, and cached audio files.
- **Car Bluetooth & Mobile Lock Screen Controls:** Media Session API integration for track title/artist/artwork display, playback state syncing, and track skip controls (including iOS Safari lock screen compatibility).
- **Multi-User Auth:** JWT-based user accounts with `bcryptjs` password hashing.
- **CLI & Background Services (macOS):** Built-in `bin/esound` CLI plus `launchd` scripts for autostart and Cloudflare Tunnel access.

## Prerequisites

- [Node.js](https://nodejs.org/) 22 or newer
- [`yt-dlp`](https://github.com/yt-dlp/yt-dlp) on your `PATH`, or anywhere you point `YTDLP_PATH` to (if neither, the copy `youtube-dl-exec` downloads during `npm install` is used, when npm runs its install script)
- [`cloudflared`](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) (optional, for remote access via `setup-tunnel.sh`)

## Quick Start

```bash
npm install
npm start
```

`better-sqlite3` needs its install script to fetch (or build) its native module. `package.json` allows it through `allowScripts`, which npm 12 checks. If you upgraded from an earlier version and see a "Could not locate the bindings file" error, run `npm rebuild better-sqlite3`.

The server starts on `http://localhost:3000` (or `PORT` if set).

### Security settings

- **First run:** an `admin` account is created with a random password, printed once in the server log. Set `ADMIN_PASSWORD` (8+ characters) before the first start to choose it yourself.
- **JWT secret:** set `JWT_SECRET` (32+ characters), or the server generates one on first run and keeps it in `.jwt-secret` (git-ignored, owner-only).
- **CORS:** off by default, since the web app is served from the same server. To allow other sites, set `ALLOWED_ORIGINS` to a comma-separated list of origins.

## Tests

```bash
npm test
```

The API tests in `test/` run against a temporary database and downloads folder, so they never touch `esound.db` or call YouTube. They run on every pull request via GitHub Actions (`.github/workflows/test.yml`). If `npm install` fails while downloading `yt-dlp`, set `YOUTUBE_DL_SKIP_DOWNLOAD=true`.

## Configuration

Set these as environment variables, or put the camelCase keys in an `esound.config.json` file next to `server.js` (environment variables win):

| Variable | `esound.config.json` key | Default | Purpose |
|---|---|---|---|
| `YTDLP_PATH` | `ytdlpPath` | `yt-dlp` on `PATH`, else the bundled copy | Path to the yt-dlp binary |
| `YTDLP_COOKIES_BROWSER` | `cookiesBrowser` | `brave` on macOS, none elsewhere | Browser yt-dlp reads YouTube cookies from (`chrome`, `firefox`, `brave:Profile 1`, ...). `none` turns it off |
| `YTDLP_COOKIES_FILE` | `cookiesFile` | none | A Netscape `cookies.txt` to use instead of a browser, useful on headless servers |
| `ESOUND_DB_PATH` | | `./esound.db` | SQLite database file |
| `PORT` | | `3000` | HTTP port |
| `JWT_SECRET` | | generated into `.jwt-secret` | Secret used to sign login tokens (see Security settings) |

The server prints the yt-dlp path and cookie source it is using at startup.

Example for a Linux server:

```bash
YTDLP_PATH=/usr/bin/yt-dlp YTDLP_COOKIES_FILE=~/youtube-cookies.txt npm start
```

## CLI (`bin/esound`)

You can manage the server, tunnel, and scraper with `bin/esound`:

```bash
./bin/esound status        # Show server status, URLs, and song/user counts
./bin/esound url           # Show your public Cloudflare tunnel URL
./bin/esound start         # Start server and tunnel
./bin/esound stop          # Stop server and tunnel
./bin/esound restart       # Restart server and tunnel
./bin/esound logs          # Show recent server logs
./bin/esound tunnel-logs   # Show recent tunnel logs
./bin/esound users         # List registered users
./bin/esound scrape <url>  # Download audio from YouTube URL(s)
```

You can also run the scraper directly:

```bash
npm run scrape -- <youtube-url>
```

## macOS Autostart & Tunnel

- `./setup-autostart.sh` — Registers a `launchd` agent (`com.esound.server`) to run the server in the background on login.
- `./setup-tunnel.sh` — Registers a `launchd` agent (`com.esound.tunnel`) to expose `http://localhost:3000` via Cloudflare Quick Tunnel.

## Project Structure

```
├── server.js            # Express API server & static file serving
├── config.js            # yt-dlp path and cookie settings
├── db.js                # SQLite (better-sqlite3) schema and database helpers
├── scraper.js           # CLI YouTube audio downloader
├── bin/esound           # Management CLI
├── setup-autostart.sh   # macOS launchd server setup
├── setup-tunnel.sh      # macOS launchd Cloudflare tunnel setup
└── public/              # PWA frontend (index.html, app.js, styles.css, sw.js, manifest.json)
```
