const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

// A stand-in for yt-dlp that logs its arguments and points at a local audio
// server, so these tests never contact YouTube.
const fakeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'esound-ytdlp-'));
const callLog = path.join(fakeDir, 'calls.log');
const answer = path.join(fakeDir, 'answer.json');
const fakeYtdlp = path.join(fakeDir, 'yt-dlp');
fs.writeFileSync(fakeYtdlp, `#!/bin/sh\necho "$1" >> "${callLog}"\ncat "${answer}"\n`, { mode: 0o755 });
process.env.YTDLP_PATH = fakeYtdlp;

const { request, setup, cleanup, createUser } = require('./helpers');

const AUDIO = Buffer.from('0123456789abcdefghij');
let app, alice, source, refusals;

const calls = () => (fs.existsSync(callLog) ? fs.readFileSync(callLog, 'utf8').trim().split('\n') : []);
const lookUp = (id, extra = {}) => request(app)
  .get('/api/stream-url')
  .query({ url: `https://youtube.com/watch?v=${id}`, ...extra })
  .set('Authorization', alice.auth);

before(async () => {
  ({ app } = await setup());
  alice = await createUser();
  source = http.createServer((req, res) => {
    if (refusals > 0) {
      refusals -= 1;
      res.writeHead(403);
      return res.end();
    }
    const [, from, to] = req.headers.range.match(/bytes=(\d+)-(\d*)/);
    const end = to ? Number(to) : AUDIO.length - 1;
    const body = AUDIO.subarray(Number(from), end + 1);
    res.writeHead(206, {
      'Content-Type': 'audio/mp4',
      'Content-Length': body.length,
      'Content-Range': `bytes ${from}-${end}/${AUDIO.length}`
    });
    res.end(body);
  });
  await new Promise(resolve => source.listen(0, '127.0.0.1', resolve));
  fs.writeFileSync(answer, JSON.stringify({
    url: `http://127.0.0.1:${source.address().port}/audio?ip=127.0.0.1`,
    title: 'A Song',
    uploader: 'An Artist',
    duration: 20
  }));
});

beforeEach(() => {
  refusals = 0;
  fs.rmSync(callLog, { force: true });
});

after(() => {
  source.close();
  cleanup();
  fs.rmSync(fakeDir, { recursive: true, force: true });
});

describe('preview streaming', () => {
  it('plays through this server instead of a YouTube link', async () => {
    const res = await lookUp('aaaaaaaaaaa');
    assert.equal(res.status, 200);
    assert.equal(res.body.title, 'A Song');
    assert.match(res.body.streamUrl, /^\/api\/stream\/aaaaaaaaaaa\?ticket=/);

    const audio = await request(app).get(res.body.streamUrl).buffer(true);
    assert.equal(audio.status, 200);
    assert.equal(audio.headers['content-range'], undefined);
    assert.deepEqual(audio.body, AUDIO);
  });

  it('supports seeking', async () => {
    const { body } = await lookUp('aaaaaaaaaaa');
    const audio = await request(app).get(body.streamUrl).set('Range', 'bytes=5-9').buffer(true);
    assert.equal(audio.status, 206);
    assert.equal(audio.headers['content-range'], `bytes 5-9/${AUDIO.length}`);
    assert.equal(audio.body.toString(), '56789');
  });

  it('looks up a new link when a saved one is refused', async () => {
    const { body } = await lookUp('bbbbbbbbbbb');
    refusals = 1;
    const audio = await request(app).get(body.streamUrl).buffer(true);
    assert.equal(audio.status, 200);
    assert.equal(calls().length, 2);
  });

  it('gives up with an error when YouTube keeps refusing', async () => {
    const { body } = await lookUp('ccccccccccc');
    refusals = 5;
    const audio = await request(app).get(body.streamUrl);
    assert.equal(audio.status, 502);
  });

  it('needs a ticket for that exact video', async () => {
    const { body } = await lookUp('aaaaaaaaaaa');
    const ticket = body.streamUrl.split('ticket=')[1];
    assert.equal((await request(app).get('/api/stream/aaaaaaaaaaa')).status, 401);
    assert.equal((await request(app).get(`/api/stream/bbbbbbbbbbb?ticket=${ticket}`)).status, 401);
    assert.equal((await request(app).get(`/api/stream/aaaaaaaaaaa?ticket=${alice.token}`)).status, 401);
  });

  it('does not accept a ticket as a login', async () => {
    const { body } = await lookUp('aaaaaaaaaaa');
    const ticket = body.streamUrl.split('ticket=')[1];
    const res = await request(app).get('/api/songs').set('Authorization', `Bearer ${ticket}`);
    assert.equal(res.status, 401);
  });

  it('never passes anything but a YouTube video to yt-dlp', async () => {
    const bad = [
      '--exec=touch /tmp/x #youtube.com',
      'http://169.254.169.254/latest?v=aaaaaaaaaaa',
      'https://youtube.com.example.com/watch?v=aaaaaaaaaaa',
      'https://youtube.com/watch?v=--version'
    ];
    for (const url of bad) {
      const stream = await request(app).get('/api/stream-url').query({ url }).set('Authorization', alice.auth);
      const download = await request(app).post('/api/download').send({ url }).set('Authorization', alice.auth);
      assert.equal(stream.status, 400, url);
      assert.equal(download.status, 400, url);
    }
    assert.deepEqual(calls(), []);
  });
});
