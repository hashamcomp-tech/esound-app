# eSound

A self-hosted personal music player and YouTube audio scraper built with Node.js, Express, SQLite (`better-sqlite3`), and a Progressive Web App (PWA) frontend.

## Features

- **Search & Stream:** Search YouTube and YouTube Music and stream audio on demand. Discover lists the last 20 songs you played from a search, to play them again with one tap.
- **For You:** Recommendations based on the songs you've saved, refreshed every 30 minutes while the page is open, plus a box to add a track by link or search. No YouTube login needed.
- **Download & Library:** Save tracks locally via `yt-dlp` into `downloads/` with metadata stored in SQLite (`esound.db`). A saved song is in the library at once: the browser downloads it while it arrives from YouTube, and the server makes its own copy in the background.
- **Playlists & Library Search:** Create and manage playlists, and filter/sort your library.
- **Offline PWA Support:** Service Worker (`public/sw.js`) and IndexedDB caching for offline library browsing, playlist playback, and cached audio files.
- **Car Bluetooth & Mobile Lock Screen Controls:** Media Session API integration for track title/artist/artwork display, playback state syncing, and track skip controls (including iOS Safari lock screen compatibility).
- **Multi-User Auth:** JWT-based user accounts with `bcryptjs` password hashing.
- **Pro plan (optional):** Free accounts keep songs in their browser only, and a paid plan, paid through JazzCash, keeps them on the server too. Off until you set it up.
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
| `YTDLP_COOKIES_FILE` | `cookiesFile` | `cookies.txt` in the data folder, if present | A Netscape `cookies.txt` to use instead of a browser, useful on headless servers |
| `YTDLP_PLAYER_CLIENTS` | `playerClients` | `default` | YouTube player clients yt-dlp tries. `default` lets yt-dlp choose |
| `ESOUND_DATA_DIR` | | the app folder (`/data` in the Docker image) | Where the database, songs and login secret are kept |
| `ESOUND_DB_PATH` | | `esound.db` in the data folder | SQLite database file |
| `ESOUND_OWNER` | `owner` | the oldest account | Username that can open the Analytics page |
| `PORT` | | `3000` | HTTP port |
| `JWT_SECRET` | | generated into `.jwt-secret` | Secret used to sign login tokens (see Security settings) |

The server prints the yt-dlp path and cookie source it is using at startup.

Example for a Linux server:

```bash
YTDLP_PATH=/usr/bin/yt-dlp YTDLP_COOKIES_FILE=~/youtube-cookies.txt npm start
```

## Pro plan

eSound can sell a Pro plan, paid in Pakistani rupees through [JazzCash](https://www.jazzcash.com.pk/business/accept-payments/payment-gateway). Songs saved by a Pro account are kept on the server. Songs saved by a free account are only downloaded in the browser: the server passes the audio on from YouTube, and keeps the song's title but no file.

Until all the required settings are there, Pro is hidden and the server keeps everyone's songs. The server log says at startup what is missing.

Set these the same way as the settings above, then restart. Keep the password and integrity salt private, and out of git (`esound.config.json` is ignored).

| Variable | `esound.config.json` key | Required | Purpose |
|---|---|---|---|
| `PRO_PRICE_PKR` | `proPricePkr` | | Price in whole rupees. Default 200 |
| `PRO_DAYS` | `proDays` | | Days of Pro per payment. Default 30 |
| `PRO_USERS` | `proUsers` | | Usernames that always have Pro, separated by commas |
| `PUBLIC_URL` | `publicUrl` | yes | Address people open eSound at, such as `https://music.example.com` |
| `JAZZCASH_MERCHANT_ID` | `jazzcashMerchantId` | yes | From JazzCash |
| `JAZZCASH_PASSWORD` | `jazzcashPassword` | yes | From JazzCash |
| `JAZZCASH_INTEGRITY_SALT` | `jazzcashIntegritySalt` | yes | From JazzCash, also called the hash key |
| `JAZZCASH_MODE` | `jazzcashMode` | | `sandbox` (default) for test payments, `production` for real money |
| `PRO_TESTERS` | `proTesters` | in sandbox | Usernames that see Pro while payments are tests. Nobody else does |

1. Sign up at the [JazzCash sandbox](https://sandbox.jazzcash.com.pk/) for test details, list your own username in `PRO_TESTERS`, and pay with one of the sandbox's test accounts.
2. For real payments, JazzCash has to approve you as a merchant with hosted checkout (page redirection). Then put in the live details and set `JAZZCASH_MODE=production`.

Only list usernames that already exist in `PRO_USERS` and `PRO_TESTERS`, or someone else could sign up with one. Songs already on the server stay there when Pro goes on sale or someone's Pro ends. When someone gets Pro, the server also copies the songs they only had in their browser. A payment lasts for its number of days and does not renew by itself. If a customer closes the page after paying, the server asks JazzCash for the result every 10 minutes for a day.

## Settings

Click your name at the bottom of the sidebar. Under **Advanced settings**:

- **Local downloads** decides whether this browser downloads your songs, so they play offline. It applies to one browser.
- **Cloud sync** decides whether the server keeps a copy of songs you save. It applies to your account. Your song list and playlists are on every device either way. When Pro is on sale, it needs Pro.

Turning one off deletes nothing: songs already in the browser or on the server stay. Turning cloud sync on also copies the songs saved while it was off. With both off, saved songs are only listed, and play from YouTube.

## Analytics and terms

The owner's account has an **Analytics** page in the sidebar: active people, songs played, devices, and the location of those who share it. The owner is the oldest account, unless `ESOUND_OWNER` names another existing one.

Nothing is recorded about anyone until they agree to the terms (`public/terms.html`). New users agree when they sign up on the website. Everyone else, including people who signed up in the Android app, is asked once and can say no. Each person then chooses to share their exact location, an approximate one (rounded to about 11 km) or none. Under **Settings > Privacy** they can change this, and turning usage data off deletes theirs. Everything is deleted after a year.

If you change what is recorded, change the terms too and raise `TERMS_VERSION` in `analytics.js`, so that everyone is asked again.

## Run it without your own computer

The `Dockerfile` packages eSound with Node, `yt-dlp` and `ffmpeg`, so it runs on any always-on machine that can run containers. Everything worth keeping (accounts, songs, login secret) lives in one folder, `/data`.

### On Fly.io

`fly.toml` has the settings: one small always-on machine, a 5 GB disk that grows as needed, and a permanent `https://<app>.fly.dev` address. Install [`flyctl`](https://fly.io/docs/flyctl/install/), then:

```bash
fly auth login
fly apps create <app>                  # pick a name, and set it as `app` in fly.toml
fly secrets set ADMIN_PASSWORD=<8+ characters>
fly deploy --ha=false                  # one machine only: the library is on one disk
```

### On a free Oracle Cloud server

Oracle's [Always Free](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm) Arm server is big enough. Create an Ubuntu 24.04 instance with the `VM.Standard.A1.Flex` shape in your home region, connect to it with SSH, then:

```bash
curl -fsSLO https://raw.githubusercontent.com/hashamcomp-tech/esound-app/main/setup-server.sh
sudo bash setup-server.sh           # installs eSound and starts it
sudo bash setup-server.sh tunnel    # asks for the tunnel token, see "Use your own domain"
```

This works on any Ubuntu server. eSound only listens on the server itself, so no ports need opening. Every night the server installs the newest `main` and `yt-dlp`, and goes back to the previous version if the new one doesn't start. To turn that off, run `sudo systemctl disable --now esound-update.timer`.

Oracle can reclaim free servers that are idle for 7 days, so keep a copy of the library elsewhere.

### On a home device or rented server

```bash
docker compose up -d --build
```

It listens on port 3000. Put HTTPS in front of it before using it from outside your home, because phones only allow offline playback on secure addresses.

### Use your own domain

A Cloudflare tunnel gives eSound a permanent address on your domain for free. The address belongs to the tunnel, so it stays the same when eSound moves to another computer.

1. Add the domain to a free [Cloudflare](https://dash.cloudflare.com/) account, then replace the nameservers at your registrar with the two Cloudflare gives you. Turn DNSSEC off at the registrar first. This can take up to 24 hours.
2. In Cloudflare, open **Networking > Tunnels** and create a tunnel. Copy the token from the install command, but don't run the command.
3. Start the tunnel, so Cloudflare shows it as Healthy:
   - **Mac:** `./setup-domain.sh music.example.com`, and paste the token when asked.
   - **Docker:** put `TUNNEL_TOKEN=<token>` in `.env`, then run `docker compose --profile domain up -d --build`. In Docker Desktop, turn on **Enable host networking** in its settings first.
4. In the tunnel, add a **Published application** route from `music.example.com` to `http://localhost:3000`.

Run the tunnel on one computer at a time. If two run it, Cloudflare splits visitors between them. Anyone with the token can run your tunnel, so keep it private.

Cloudflare's [terms](https://www.cloudflare.com/service-specific-terms-application-services/) let it restrict free accounts that mostly serve audio or other large files.

### Moving your library

```bash
# On the old computer. Safe while eSound is running.
node scripts/library.js export library.tar

# On the new one, after copying library.tar into its data folder, then restart it.
node scripts/library.js import /data/library.tar
```

The archive holds password hashes, so delete it from both sides afterwards. Accounts and passwords carry over. Everyone signs in once at the new address and saves it to their home screen again.

### If YouTube blocks the server

YouTube often refuses cloud servers with "Sign in to confirm you're not a bot". Songs already in the library keep playing, but previews and new downloads fail.

A Mac at home can fetch those songs instead. The server still tries every song itself first and only asks the Mac when that fails. The Mac calls the server, so nothing at home is opened to the internet. Blocked songs need the Mac to be on, awake and logged in.

```bash
# On the server: shows a key. Keep it private.
sudo bash setup-server.sh home

# On the Mac, in its copy of eSound. Asks for the key.
./setup-home.sh https://music.example.com
```

The Mac's log is `home-worker.log`. Without a Mac, you can export a `cookies.txt` from a browser signed in to YouTube, put it in the data folder and restart. It expires from time to time and has to be replaced. Use a spare Google account, since YouTube can restrict accounts used this way.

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
- `./setup-tunnel.sh` — Registers a `launchd` agent (`com.esound.tunnel`) to expose `http://localhost:3000` via Cloudflare Quick Tunnel. The address changes when it restarts.
- `./setup-domain.sh <address>` — Registers a `launchd` agent (`com.esound.domain`) for a permanent address. See [Use your own domain](#use-your-own-domain).

## Project Structure

```
├── server.js            # Express API server & static file serving
├── config.js            # yt-dlp path and cookie settings
├── recommendations.js   # Picks songs for the For You page
├── stream-proxy.js      # Relays preview audio from YouTube
├── song-saver.js        # Makes the server's copy of saved songs in the background
├── pro.js               # Pro plan: who has it, and payments
├── analytics.js         # Usage analytics: what is recorded, and who can see it
├── payments/jazzcash.js # JazzCash checkout and result checks
├── scripts/library.js   # Moves or backs up a whole library
├── Dockerfile, fly.toml, compose.yaml  # Always-on hosting
├── db.js                # SQLite (better-sqlite3) schema and database helpers
├── scraper.js           # CLI YouTube audio downloader
├── bin/esound           # Management CLI
├── setup-autostart.sh   # macOS launchd server setup
├── setup-tunnel.sh      # macOS launchd Cloudflare tunnel setup
└── public/              # PWA frontend (index.html, app.js, pro.js, settings.js, history.js, privacy.js, analytics.js, queue.js, terms.html, styles.css, sw.js, manifest.json)
```
