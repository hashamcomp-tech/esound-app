const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

// A stand-in for yt-dlp. It answers lookups with answer.json and "downloads" an
// MP3, but waits for as long as the `hold` file exists and fails if `fail` does.
const fakeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'esound-saving-'));
const file = name => path.join(fakeDir, name);
fs.writeFileSync(file('yt-dlp'), `#!/bin/sh
echo "$@" >> "${file('calls.log')}"
case "$*" in *--dump-single-json*) cat "${file('answer.json')}"; exit;; esac
while [ -e "${file('hold')}" ]; do sleep 0.05; done
[ -e "${file('fail')}" ] && { echo "no such video" >&2; exit 1; }
while [ "$1" != "--output" ]; do shift; done
echo "server copy" > "$(echo "$2" | sed 's/%(ext)s/mp3/')"
`, { mode: 0o755 });
process.env.YTDLP_PATH = file('yt-dlp');

const { request, setup, cleanup, createUser } = require('./helpers');

let app, db, downloadsDir, alice, source;
let counter = 0;

const newVideo = () => `video${String(counter += 1).padStart(6, '0')}`;
const save = (videoId, details = {}) => request(app)
  .post('/api/download')
  .set('Authorization', alice.auth)
  .send({ url: `https://youtube.com/watch?v=${videoId}`, ...details });
const songs = async () => (await request(app).get('/api/songs').set('Authorization', alice.auth)).body.songs;
const downloads = () => fs.readFileSync(file('calls.log'), 'utf8').split('\n').filter(l => l.includes('--extract-audio')).length;

async function until(check) {
  for (let i = 0; i < 100; i++) {
    const result = await check();
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('Gave up waiting');
}
const reaches = (id, status) => until(async () => (await songs()).find(s => s.id === id && s.status === status));

before(async () => {
  ({ app, db, downloadsDir } = await setup());
  alice = await createUser();
  source = http.createServer((req, res) => {
    res.writeHead(206, { 'Content-Type': 'audio/mp4', 'Content-Length': 12, 'Content-Range': 'bytes 0-11/12' });
    res.end('live from yt');
  });
  await new Promise(resolve => source.listen(0, '127.0.0.1', resolve));
  fs.writeFileSync(file('answer.json'), JSON.stringify({
    url: `http://127.0.0.1:${source.address().port}/audio`,
    title: 'Looked up title',
    uploader: 'Looked up artist',
    duration: 200,
    thumbnail: 'https://i.ytimg.com/a.jpg'
  }));
});

beforeEach(() => {
  fs.rmSync(file('hold'), { force: true });
  fs.rmSync(file('fail'), { force: true });
  fs.writeFileSync(file('calls.log'), '');
});

after(() => {
  source.close();
  cleanup();
  fs.rmSync(fakeDir, { recursive: true, force: true });
});

describe('saving a song', () => {
  it('lists it at once and makes the server copy afterwards', async () => {
    fs.writeFileSync(file('hold'), '');
    const { body } = await save(newVideo(), { title: 'My Song', artist: 'Band', duration: 180, thumbnail: 'https://img.test/a.jpg' });
    assert.equal(body.song.status, 'saving');
    assert.equal(body.song.title, 'My Song');
    assert.equal((await songs())[0].id, body.song.id);

    // Playable from YouTube meanwhile
    const live = await request(app).get(`/audio/live/${body.song.filename}`).buffer(true);
    assert.equal(live.status, 200);
    assert.equal(live.body.toString(), 'live from yt');
    assert.equal((await request(app).get(`/audio/${body.song.filename}`)).status, 404);

    fs.rmSync(file('hold'));
    const ready = await reaches(body.song.id, 'ready');
    assert.equal(ready.title, 'My Song');
    assert.equal(ready.filesize, 'server copy\n'.length);
    assert.equal((await request(app).get(`/audio/${ready.filename}`)).status, 200);
    // A player that started on the live copy keeps getting the same file
    const later = await request(app).get(`/audio/live/${ready.filename}`).buffer(true);
    assert.equal(later.body.toString(), 'live from yt');
  });

  it('looks up the details of a pasted link', async () => {
    const { body } = await save(newVideo());
    assert.equal(body.song.title, 'Adding song…');
    const song = await reaches(body.song.id, 'ready');
    assert.deepEqual(
      [song.title, song.artist, song.duration, song.thumbnail],
      ['Looked up title', 'Looked up artist', 200, 'https://i.ytimg.com/a.jpg']
    );
  });

  it('ignores details it cannot use', async () => {
    const { body } = await save(newVideo(), { title: { a: 1 }, duration: 'long', thumbnail: 'javascript:alert(1)' });
    assert.equal(body.song.title, 'Adding song…');
    assert.equal(body.song.thumbnail, null);
    await reaches(body.song.id, 'ready');
  });

  it('adds a song only once, even when saved again straight away', async () => {
    const id = newVideo();
    const [first, second] = [await save(id), await save(id)];
    assert.equal(second.body.alreadyExists, true);
    assert.equal(second.body.song.id, first.body.song.id);
    await reaches(first.body.song.id, 'ready');
    assert.equal(downloads(), 1);
  });

  it('marks a song that could not be saved, and can try again', async () => {
    fs.writeFileSync(file('fail'), '');
    const { body } = await save(newVideo());
    await reaches(body.song.id, 'failed');

    const mallory = await createUser();
    const retry = auth => request(app).post(`/api/songs/${body.song.id}/retry`).set('Authorization', auth);
    assert.equal((await retry(mallory.auth)).status, 404);

    fs.rmSync(file('fail'));
    assert.equal((await retry(alice.auth)).body.song.status, 'saving');
    await reaches(body.song.id, 'ready');
  });

  it('leaves no files behind for a song deleted while it was being saved', async () => {
    fs.writeFileSync(file('hold'), '');
    const { body } = await save(newVideo());
    await until(() => downloads() === 1);
    await request(app).delete(`/api/songs/${body.song.id}`).set('Authorization', alice.auth);
    const before = fs.readdirSync(downloadsDir).length;
    fs.rmSync(file('hold'));
    await new Promise(resolve => setTimeout(resolve, 400));
    assert.equal(fs.readdirSync(downloadsDir).length, before);
    assert.equal(db.getSongById(body.song.id, alice.user.id), null);
  });

  it('has no live audio for unknown or uploaded songs', async () => {
    assert.equal((await request(app).get('/audio/live/nope.mp3')).status, 404);
  });
});

describe('cloud sync', () => {
  const setSync = (cloudSync, auth = alice.auth) => request(app).put('/api/settings').set('Authorization', auth).send({ cloudSync });
  const hasFile = song => fs.existsSync(path.join(downloadsDir, song.filename));
  beforeEach(() => setSync(true));

  it('is on to begin with, and separate for each user', async () => {
    const bob = await createUser();
    await setSync(false);
    const read = auth => request(app).get('/api/settings').set('Authorization', auth);
    assert.deepEqual((await read(bob.auth)).body, { cloudSync: true, cloudSyncAvailable: true });
    assert.deepEqual((await read(alice.auth)).body, { cloudSync: false, cloudSyncAvailable: true });
  });

  it('needs a login and a true or false value', async () => {
    assert.equal((await request(app).get('/api/settings')).status, 401);
    assert.equal((await request(app).put('/api/settings').send({ cloudSync: false })).status, 401);
    assert.equal((await setSync('no')).status, 400);
  });

  it('stores no new songs when off, keeps the old ones, and catches up when on', async () => {
    const old = (await save(newVideo())).body.song;
    await reaches(old.id, 'ready');

    await setSync(false);
    const { body } = await save(newVideo());
    assert.equal(body.song.status, 'browser');
    await until(async () => (await songs()).find(s => s.id === body.song.id).title === 'Looked up title');
    assert.equal(hasFile(body.song), false);
    assert.equal(hasFile(old), true);
    assert.equal((await request(app).get(`/audio/live/${body.song.filename}`)).status, 200);

    await setSync(true);
    await reaches(body.song.id, 'ready');
    assert.equal(hasFile(body.song), true);
  });

  it('drops copies still being made when turned off', async () => {
    fs.writeFileSync(file('hold'), '');
    const { body } = await save(newVideo());
    await until(() => downloads() === 1);
    await setSync(false);
    fs.rmSync(file('hold'));
    await new Promise(resolve => setTimeout(resolve, 400));
    assert.equal((await songs()).find(s => s.id === body.song.id).status, 'browser');
    assert.equal(hasFile(body.song), false);
  });

  it('refuses uploads when off', async () => {
    await setSync(false);
    const res = await request(app).post('/api/upload').set('Authorization', alice.auth).attach('audio', Buffer.from('x'), 'x.mp3');
    assert.equal(res.status, 409);
  });
});
