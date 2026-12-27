const { describe, it, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Two stand-ins for yt-dlp. The server's is refused by YouTube unless `open`
// exists. The home computer's downloads song.m4a, unless `home-fail` exists.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'esound-home-test-'));
const file = name => path.join(dir, name);
const answer = JSON.stringify({ url: 'http://127.0.0.1:9/audio', title: 'Söng “one”', uploader: 'Band', duration: 1, thumbnail: 'https://i.ytimg.com/a.jpg' });
fs.writeFileSync(file('answer.json'), answer);
fs.writeFileSync(file('server-yt-dlp'), `#!/bin/sh
echo "$@" >> "${file('server.log')}"
[ -e "${file('open')}" ] && { cat "${file('answer.json')}"; exit; }
echo "ERROR: Sign in to confirm you're not a bot" >&2; exit 1
`, { mode: 0o755 });
fs.writeFileSync(file('home-yt-dlp'), `#!/bin/sh
echo "$@" >> "${file('home.log')}"
[ -e "${file('home-fail')}" ] && { echo "ERROR: Video unavailable" >&2; exit 1; }
while [ "$1" != "--output" ]; do shift; done
cp "${file('song.m4a')}" "$(echo "$2" | sed 's/%(ext)s/m4a/')"
cat "${file('answer.json')}"
`, { mode: 0o755 });
execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=1', file('song.m4a')]);
process.env.YTDLP_PATH = file('server-yt-dlp');
process.env.ESOUND_DATA_DIR = dir;

const { request, setup, cleanup, createUser } = require('./helpers');
const KEY = 'a'.repeat(64);

let app, downloadsDir, alice, server, address, worker;
let counter = 0;
const newVideo = () => `home0${String(counter += 1).padStart(6, '0')}`;
const lines = name => (fs.existsSync(file(name)) ? fs.readFileSync(file(name), 'utf8').trim().split('\n').filter(Boolean) : []);
const preview = videoId => request(server).get('/api/stream-url').query({ url: `https://youtu.be/${videoId}` }).set('Authorization', alice.auth);

function startWorker(key = KEY) {
  fs.writeFileSync(file('worker.json'), JSON.stringify({ server: address, key }));
  worker = spawn(process.execPath, [path.join(__dirname, '../home-worker.js')], {
    env: { ...process.env, YTDLP_PATH: file('home-yt-dlp'), ESOUND_HOME_SETTINGS: file('worker.json'), ESOUND_HOME_RETRY_MS: '100' },
    stdio: 'ignore'
  });
}

before(async () => {
  ({ app, downloadsDir } = await setup());
  alice = await createUser();
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  address = `http://127.0.0.1:${server.address().port}`;
});
beforeEach(() => {
  fs.writeFileSync(file('.home-key'), `${KEY}\n`);
  for (const name of ['open', 'home-fail', 'server.log', 'home.log']) fs.rmSync(file(name), { force: true });
});
afterEach(async () => {
  if (!worker) return;
  // Wait until it is gone, or it could still take the next test's song and lose it
  const gone = new Promise(resolve => worker.once('exit', resolve));
  worker.kill();
  await gone;
  worker = null;
});
after(() => {
  server.closeAllConnections();
  server.close();
  cleanup();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('fetching blocked songs from home', () => {
  it('plays a song the server was refused, with seeking', async () => {
    startWorker();
    const videoId = newVideo();
    const { status, body } = await preview(videoId);
    assert.equal(status, 200);
    assert.equal(body.title, 'Söng “one”');
    assert.equal(lines('server.log').length, 1, 'the server tries first');

    const audio = await fetch(address + body.streamUrl);
    assert.equal(audio.headers.get('content-type'), 'audio/mp4');
    assert.deepEqual(Buffer.from(await audio.arrayBuffer()), fs.readFileSync(file('song.m4a')));
    const part = await fetch(address + body.streamUrl, { headers: { Range: 'bytes=4-7' } });
    assert.equal(part.status, 206);
    assert.equal(await part.text(), 'ftyp');
    assert.equal(lines('home.log').length, 1, 'fetched once');
    assert.match(lines('home.log')[0], /--force-ipv4/);
  });

  it('does not ask home when the server can get the song itself', async () => {
    fs.writeFileSync(file('open'), '');
    startWorker();
    assert.equal((await preview(newVideo())).status, 200);
    assert.equal(lines('home.log').length, 0);
  });

  it('asks home when YouTube gives a link but refuses the audio', async () => {
    fs.writeFileSync(file('open'), '');
    startWorker();
    const { body } = await preview(newVideo());
    const audio = await fetch(address + body.streamUrl);
    assert.equal(audio.status, 200);
    assert.equal((await audio.arrayBuffer()).byteLength, fs.statSync(file('song.m4a')).size);
  });

  it('saves a blocked song as an MP3', async () => {
    startWorker();
    const { body } = await request(server).post('/api/download').set('Authorization', alice.auth).send({ url: `https://youtu.be/${newVideo()}` });
    let song;
    for (let i = 0; i < 100 && song?.status !== 'ready'; i++) {
      await new Promise(resolve => setTimeout(resolve, 100));
      song = (await request(server).get('/api/songs').set('Authorization', alice.auth)).body.songs.find(s => s.id === body.song.id);
      assert.notEqual(song.status, 'failed');
    }
    assert.equal(song.status, 'ready');
    const kind = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=format_name', '-of', 'csv=p=0', path.join(downloadsDir, song.filename)], { encoding: 'utf8' });
    assert.equal(kind.trim(), 'mp3');
    assert.equal(lines('home.log').length, 1);
  });

  it('passes on why home could not fetch it', async () => {
    fs.writeFileSync(file('home-fail'), '');
    startWorker();
    const { status, body } = await preview(newVideo());
    assert.equal(status, 500);
    assert.match(body.error, /home computer could not fetch.*Video unavailable/);
  });

  it('refuses a wrong key, and is off without one', async () => {
    const ask = key => request(server).get('/api/home/jobs').set('Authorization', `Bearer ${key}`);
    assert.equal((await ask('b'.repeat(64))).status, 401);
    fs.rmSync(file('.home-key'));
    assert.equal((await ask('')).status, 404);
    const { body } = await preview(newVideo());
    assert.match(body.error, /not a bot/);
  });

  it('says so when the home computer is off', async () => {
    // Long enough for the last worker to count as gone
    await new Promise(resolve => setTimeout(resolve, 8100));
    const { status, body } = await preview(newVideo());
    assert.equal(status, 500);
    assert.match(body.error, /home computer that fetches blocked songs is off/);
  });
});
