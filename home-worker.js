// Runs on a computer at home and fetches the songs YouTube won't give the
// server. See home-fetch.js. setup-home.sh writes the settings file and keeps
// this running.

const fs = require('fs');
const os = require('os');
const path = require('path');
const config = require('./config');

const SETTINGS_FILE = process.env.ESOUND_HOME_SETTINGS || path.join(config.dataDir, '.home-worker.json');
const AT_ONCE = 3;
const RETRY_MS = Number(process.env.ESOUND_HOME_RETRY_MS) || 5000;

const { server, key } = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
const headers = { Authorization: `Bearer ${key}`, 'User-Agent': 'eSound-home-worker' };
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function call(address, options = {}) {
  const res = await fetch(new URL(`/api/home/${address}`, server), {
    ...options,
    headers: { ...headers, ...options.headers },
    redirect: 'error', // Never take the key to another address
    // Also ends requests left hanging after the computer was asleep
    signal: AbortSignal.timeout(60000)
  });
  if (!res.ok) throw new Error(`${server} answered ${res.status}`);
  return res;
}

async function fetchSong({ id, videoId }) {
  if (!/^[\w-]{11}$/.test(videoId)) throw new Error('Not a YouTube video ID');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'esound-home-'));
  try {
    const info = await config.youtubedl(`https://www.youtube.com/watch?v=${videoId}`, {
      dumpSingleJson: true,
      noSimulate: true, // Looks up the details and downloads in one go
      format: 'bestaudio[ext=m4a]/bestaudio[acodec!=none]/bestaudio/best',
      maxFilesize: '90M',
      // Some YouTube audio servers never answer over IPv6 from here, and yt-dlp
      // waits 20 seconds before it tries IPv4
      forceIpv4: true,
      output: path.join(dir, 'song.%(ext)s'),
      ...config.ytdlpBaseOptions()
    });
    const [name] = fs.readdirSync(dir).filter(file => /^song\.\w+$/.test(file) && !file.endsWith('.part'));
    if (!name) throw new Error('No audio, or more than 90 MB of it');
    const song = {
      ext: path.extname(name).slice(1),
      title: info.title,
      artist: info.uploader || info.channel || 'Unknown Artist',
      duration: info.duration,
      thumbnail: info.thumbnail
    };
    await call(`jobs/${id}/audio`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'X-Song': encodeURIComponent(JSON.stringify(song)) },
      body: fs.readFileSync(path.join(dir, name))
    });
    console.log(`Sent ${videoId}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function work() {
  let lastProblem = null;
  for (;;) {
    let job;
    try {
      const res = await call('jobs');
      job = res.status === 204 ? null : await res.json();
      if (lastProblem) console.log('Connected again');
      lastProblem = null;
    } catch (error) {
      // Said once, or a night offline would fill the log
      if (error.message !== lastProblem) console.error(`Could not ask for work: ${error.message}`);
      lastProblem = error.message;
      await pause(RETRY_MS);
      continue;
    }
    if (!job) continue;
    try {
      await fetchSong(job);
    } catch (error) {
      console.error(`Could not fetch ${job.videoId}: ${error.message}`);
      await call(`jobs/${job.id}/failed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ error: error.message.split('\n').find(line => line.includes('ERROR')) || error.message.split('\n')[0] })
      }).catch(() => {}); // The server gives up by itself
    }
  }
}

console.log(`Fetching blocked songs for ${server}. ${config.describe()}`);
for (let i = 0; i < AT_ONCE; i++) work();
