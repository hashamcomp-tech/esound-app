const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { request, setup, cleanup, createUser } = require('./helpers');

let app;
before(async () => { ({ app } = await setup()); });
after(cleanup);

const videoId = n => `video${String(n).padStart(6, '0')}`;
const song = (n, extra = {}) => ({
  videoId: videoId(n), title: `Song ${n}`, artist: 'Band', duration: 200, thumbnail: 'https://example.com/a.jpg', ...extra
});
const list = user => request(app).get('/api/search-history').set('Authorization', user.auth);
const play = (user, body) => request(app).post('/api/search-history').set('Authorization', user.auth).send(body);
const ids = res => res.body.items.map(item => item.id);

describe('songs played from a search', () => {
  it('requires auth', async () => {
    assert.equal((await request(app).get('/api/search-history')).status, 401);
    assert.equal((await request(app).post('/api/search-history').send(song(1))).status, 401);
    assert.equal((await request(app).delete(`/api/search-history/${videoId(1)}`)).status, 401);
  });

  it('lists the latest first, each once, in the shape of search results', async () => {
    const user = await createUser();
    for (const n of [1, 2, 1]) assert.equal((await play(user, song(n))).status, 200);
    const res = await list(user);
    assert.deepEqual(ids(res), [videoId(1), videoId(2)]);
    assert.deepEqual(res.body.items[0], {
      id: videoId(1), title: 'Song 1', channel: 'Band', durationSeconds: 200, thumbnail: 'https://example.com/a.jpg'
    });
  });

  it('keeps each user\'s list apart, also when removing', async () => {
    const [alice, bob] = [await createUser(), await createUser()];
    await play(alice, song(1));
    await play(bob, song(1));
    const res = await request(app).delete(`/api/search-history/${videoId(1)}`).set('Authorization', bob.auth);
    assert.deepEqual(ids(res), []);
    assert.deepEqual(ids(await list(alice)), [videoId(1)]);
  });

  it('keeps the last 20', async () => {
    const user = await createUser();
    for (let n = 1; n <= 22; n++) await play(user, song(n));
    const kept = ids(await list(user));
    assert.equal(kept.length, 20);
    assert.equal(kept[0], videoId(22));
    assert.equal(kept[19], videoId(3));
  });

  it('refuses what isn\'t a song, and drops unsafe pictures', async () => {
    const user = await createUser();
    assert.equal((await play(user, song(1, { videoId: 'nope' }))).status, 400);
    assert.equal((await play(user, song(1, { title: ' ' }))).status, 400);
    const res = await play(user, song(1, { thumbnail: 'javascript:alert(1)' }));
    assert.equal(res.body.items[0].thumbnail, null);
  });
});
