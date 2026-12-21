const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { request, setup, cleanup, createUser } = require('./helpers');

let app;
let downloadsDir;
let alice;

before(async () => {
  ({ app, downloadsDir } = await setup());
  alice = await createUser();
});
after(cleanup);

describe('POST /api/upload', () => {
  it('requires auth', async () => {
    const res = await request(app)
      .post('/api/upload')
      .attach('audio', Buffer.from('fake audio'), 'song.mp3');
    assert.equal(res.status, 401);
  });

  it('rejects a request with no file', async () => {
    const res = await request(app).post('/api/upload').set('Authorization', alice.auth).field('title', 'x');
    assert.equal(res.status, 400);
  });

  it('saves the file and adds the song to the library', async () => {
    const audio = Buffer.from('fake audio bytes');
    const res = await request(app)
      .post('/api/upload')
      .set('Authorization', alice.auth)
      .field('title', 'My Upload')
      .field('artist', 'Me')
      .field('duration', '212.5')
      .field('youtubeId', 'abc123')
      .attach('audio', audio, 'song.mp3');

    assert.equal(res.status, 200);
    const { song } = res.body;
    assert.equal(song.title, 'My Upload');
    assert.equal(song.artist, 'Me');
    assert.equal(song.duration, 212.5);
    assert.equal(song.youtube_id, 'abc123');
    assert.equal(song.user_id, alice.user.id);
    assert.equal(song.filesize, audio.length);

    const filePath = path.join(downloadsDir, song.filename);
    assert.deepEqual(fs.readFileSync(filePath), audio);

    const list = await request(app).get('/api/songs').set('Authorization', alice.auth);
    assert.ok(list.body.songs.some((s) => s.id === song.id));
  });

  it('uses the client-supplied id when sent before the file', async () => {
    const res = await request(app)
      .post('/api/upload')
      .set('Authorization', alice.auth)
      .field('id', 'client-chosen-id')
      .attach('audio', Buffer.from('x'), 'song.mp3');

    assert.equal(res.status, 200);
    assert.equal(res.body.song.id, 'client-chosen-id');
    assert.ok(fs.existsSync(path.join(downloadsDir, 'client-chosen-id.mp3')));
  });

  it('fills in default metadata', async () => {
    const res = await request(app)
      .post('/api/upload')
      .set('Authorization', alice.auth)
      .attach('audio', Buffer.from('x'), 'song.mp3');

    assert.equal(res.status, 200);
    assert.equal(res.body.song.title, 'Unknown Title');
    assert.equal(res.body.song.artist, 'Unknown Artist');
  });
});
