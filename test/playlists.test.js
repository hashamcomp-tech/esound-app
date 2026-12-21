const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { request, setup, cleanup, createUser, addSong } = require('./helpers');

let app;
let alice;
let bob;

before(async () => {
  ({ app } = await setup());
  alice = await createUser();
  bob = await createUser();
});
after(cleanup);

async function createPlaylist(user, name) {
  const res = await request(app).post('/api/playlists').set('Authorization', user.auth).send({ name });
  assert.equal(res.status, 200);
  return res.body.playlist;
}

describe('playlists', () => {
  it('require auth', async () => {
    assert.equal((await request(app).get('/api/playlists')).status, 401);
    assert.equal((await request(app).post('/api/playlists').send({ name: 'x' })).status, 401);
  });

  it('creates a playlist with a trimmed name', async () => {
    const playlist = await createPlaylist(alice, '  Road Trip  ');
    assert.equal(playlist.name, 'Road Trip');
    assert.equal(playlist.song_count, 0);
    assert.equal(playlist.user_id, alice.user.id);
  });

  it('rejects a blank name', async () => {
    const res = await request(app).post('/api/playlists').set('Authorization', alice.auth).send({ name: '   ' });
    assert.equal(res.status, 400);
  });

  it('lists only the current user\'s playlists', async () => {
    await createPlaylist(bob, 'Bob Mix');
    const res = await request(app).get('/api/playlists').set('Authorization', alice.auth);
    assert.equal(res.status, 200);
    assert.ok(res.body.playlists.length >= 1);
    assert.ok(res.body.playlists.every((p) => p.user_id === alice.user.id));
  });

  it('adds, lists and removes songs', async () => {
    const playlist = await createPlaylist(alice, 'Gym');
    const song1 = addSong(alice.user.id, { title: 'First' });
    const song2 = addSong(alice.user.id, { title: 'Second' });

    for (const song of [song1, song2]) {
      const res = await request(app)
        .post(`/api/playlists/${playlist.id}/songs`)
        .set('Authorization', alice.auth)
        .send({ songId: song.id });
      assert.equal(res.status, 200);
    }

    // Adding the same song twice is a no-op.
    await request(app)
      .post(`/api/playlists/${playlist.id}/songs`)
      .set('Authorization', alice.auth)
      .send({ songId: song1.id });

    let res = await request(app).get(`/api/playlists/${playlist.id}/songs`).set('Authorization', alice.auth);
    assert.equal(res.status, 200);
    assert.equal(res.body.playlist.id, playlist.id);
    assert.deepEqual(res.body.songs.map((s) => s.id).sort(), [song1.id, song2.id].sort());

    const list = await request(app).get('/api/playlists').set('Authorization', alice.auth);
    assert.equal(list.body.playlists.find((p) => p.id === playlist.id).song_count, 2);

    res = await request(app)
      .delete(`/api/playlists/${playlist.id}/songs/${song1.id}`)
      .set('Authorization', alice.auth);
    assert.equal(res.status, 200);

    res = await request(app).get(`/api/playlists/${playlist.id}/songs`).set('Authorization', alice.auth);
    assert.deepEqual(res.body.songs.map((s) => s.id), [song2.id]);
  });

  it('requires songId when adding a song', async () => {
    const playlist = await createPlaylist(alice, 'Empty');
    const res = await request(app)
      .post(`/api/playlists/${playlist.id}/songs`)
      .set('Authorization', alice.auth)
      .send({});
    assert.equal(res.status, 400);
  });

  it('hides another user\'s playlist', async () => {
    const playlist = await createPlaylist(bob, 'Private');

    const get = await request(app).get(`/api/playlists/${playlist.id}/songs`).set('Authorization', alice.auth);
    assert.equal(get.status, 404);

    const add = await request(app)
      .post(`/api/playlists/${playlist.id}/songs`)
      .set('Authorization', alice.auth)
      .send({ songId: 'whatever' });
    assert.equal(add.status, 404);

    const del = await request(app).delete(`/api/playlists/${playlist.id}`).set('Authorization', alice.auth);
    assert.equal(del.status, 404);

    const removeSong = await request(app)
      .delete(`/api/playlists/${playlist.id}/songs/whatever`)
      .set('Authorization', alice.auth);
    assert.equal(removeSong.status, 404);
  });

  it('refuses to add another user\'s song to a playlist', async () => {
    const playlist = await createPlaylist(alice, 'Mine');
    const bobSong = addSong(bob.user.id, { title: 'Not Yours' });
    const res = await request(app)
      .post(`/api/playlists/${playlist.id}/songs`)
      .set('Authorization', alice.auth)
      .send({ songId: bobSong.id });
    assert.equal(res.status, 404);
  });

  it('deletes a playlist', async () => {
    const playlist = await createPlaylist(alice, 'Temporary');
    const res = await request(app).delete(`/api/playlists/${playlist.id}`).set('Authorization', alice.auth);
    assert.equal(res.status, 200);

    const get = await request(app).get(`/api/playlists/${playlist.id}/songs`).set('Authorization', alice.auth);
    assert.equal(get.status, 404);
  });

  it('returns 404 when deleting a playlist that does not exist', async () => {
    const res = await request(app).delete('/api/playlists/missing').set('Authorization', alice.auth);
    assert.equal(res.status, 404);
  });
});
