const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { request, setup, cleanup, createUser, addSong } = require('./helpers');

let app;
let downloadsDir;
let alice;
let bob;

before(async () => {
  ({ app, downloadsDir } = await setup());
  alice = await createUser();
  bob = await createUser();
});
after(cleanup);

describe('GET /api/songs', () => {
  it('requires auth', async () => {
    const res = await request(app).get('/api/songs');
    assert.equal(res.status, 401);
  });

  it('returns an empty library for a new user', async () => {
    const res = await request(app).get('/api/songs').set('Authorization', alice.auth);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { songs: [], count: 0 });
  });

  it('returns only the current user\'s songs', async () => {
    addSong(alice.user.id, { title: 'Banana', artist: 'Fruit Band' });
    addSong(alice.user.id, { title: 'apple', artist: 'Orchard' });
    addSong(bob.user.id, { title: 'Bob Only' });

    const res = await request(app).get('/api/songs').set('Authorization', alice.auth);
    assert.equal(res.status, 200);
    assert.equal(res.body.count, 2);
    assert.ok(res.body.songs.every((s) => s.user_id === alice.user.id));
  });

  it('filters by title or artist with ?q=', async () => {
    const byTitle = await request(app).get('/api/songs?q=bana').set('Authorization', alice.auth);
    assert.deepEqual(byTitle.body.songs.map((s) => s.title), ['Banana']);

    const byArtist = await request(app).get('/api/songs?q=orchard').set('Authorization', alice.auth);
    assert.deepEqual(byArtist.body.songs.map((s) => s.title), ['apple']);
  });

  it('sorts alphabetically, ignoring case, with ?sort=alpha', async () => {
    const res = await request(app).get('/api/songs?sort=alpha').set('Authorization', alice.auth);
    assert.deepEqual(res.body.songs.map((s) => s.title), ['apple', 'Banana']);
  });
});

describe('DELETE /api/songs/:id', () => {
  it('deletes the song and its audio file', async () => {
    const song = addSong(alice.user.id, { title: 'To Delete' });
    const filePath = path.join(downloadsDir, song.filename);
    fs.writeFileSync(filePath, 'fake audio');

    const res = await request(app).delete(`/api/songs/${song.id}`).set('Authorization', alice.auth);
    assert.equal(res.status, 200);
    assert.equal(fs.existsSync(filePath), false);

    const list = await request(app).get('/api/songs').set('Authorization', alice.auth);
    assert.ok(!list.body.songs.some((s) => s.id === song.id));
  });

  it('does not delete another user\'s song', async () => {
    const song = addSong(bob.user.id, { title: 'Bob Keeps This' });
    const filePath = path.join(downloadsDir, song.filename);
    fs.writeFileSync(filePath, 'fake audio');

    await request(app).delete(`/api/songs/${song.id}`).set('Authorization', alice.auth);

    assert.equal(fs.existsSync(filePath), true);
    const list = await request(app).get('/api/songs').set('Authorization', bob.auth);
    assert.ok(list.body.songs.some((s) => s.id === song.id));
  });

  it('requires auth', async () => {
    const res = await request(app).delete('/api/songs/anything');
    assert.equal(res.status, 401);
  });
});

describe('POST /api/download', () => {
  it('rejects non-YouTube URLs before calling yt-dlp', async () => {
    const res = await request(app)
      .post('/api/download')
      .set('Authorization', alice.auth)
      .send({ url: 'https://example.com/song.mp3' });
    assert.equal(res.status, 400);
  });

  it('requires auth', async () => {
    const res = await request(app).post('/api/download').send({ url: 'https://youtube.com/watch?v=x' });
    assert.equal(res.status, 401);
  });
});

describe('GET /api/search', () => {
  it('requires auth', async () => {
    const res = await request(app).get('/api/search?q=test');
    assert.equal(res.status, 401);
  });

  it('returns no results for an empty query without calling YouTube', async () => {
    const res = await request(app).get('/api/search').set('Authorization', alice.auth);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { results: [] });
  });
});

describe('GET /api/stream-url', () => {
  it('requires auth', async () => {
    const res = await request(app).get('/api/stream-url?url=https://youtube.com/watch?v=x');
    assert.equal(res.status, 401);
  });

  it('requires a url', async () => {
    const res = await request(app).get('/api/stream-url').set('Authorization', alice.auth);
    assert.equal(res.status, 400);
  });
});
