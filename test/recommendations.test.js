const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const YTMusic = require('ytmusic-api');
const { request, setup, cleanup, createUser, addSong } = require('./helpers');
const { createRecommender } = require('../recommendations');

const track = (id, name = `Track ${id}`) => ({
  videoId: id, name, artist: { name: 'Band' }, duration: 200,
  thumbnails: [{ url: 'big', width: 544 }, { url: 'small', width: 60 }]
});
const saved = (id, extra = {}) => ({ id: `song-${id}`, youtube_id: id, title: `Saved ${id}`, artist: 'Band', ...extra });

describe('picking recommendations', () => {
  let clock, asked, queueFor, recommend;

  beforeEach(() => {
    clock = 1_000_000;
    asked = [];
    queueFor = id => Array.from({ length: 20 }, (_, i) => track(`${id}-${i}`));
    ({ recommend } = createRecommender({
      now: () => clock,
      getUpNexts: async (id) => { asked.push(id); return queueFor(id); }
    }));
  });

  it('groups songs under the newest saved song and up to three others', async () => {
    const groups = await recommend('u', ['a', 'b', 'c', 'd', 'e', 'f'].map(id => saved(id)));
    assert.equal(groups.length, 4);
    assert.deepEqual(groups[0].basedOn, { id: 'song-a', title: 'Saved a' });
    assert.ok(groups.every(g => g.items.length === 8));
    assert.equal(groups[0].items[0].thumbnail, 'big');
  });

  it('leaves out saved songs, other uploads of them, and repeats', async () => {
    queueFor = () => [track('b'), track('other-upload', 'saved A'), track('x'), track('x2', 'Track x'), track('y')];
    const groups = await recommend('u', [saved('a'), saved('b')]);
    assert.deepEqual(groups.flatMap(g => g.items.map(i => i.title)).sort(), ['Track x', 'Track y']);
  });

  it('returns nothing for a library without YouTube songs', async () => {
    assert.deepEqual(await recommend('u', [saved(null)]), []);
    assert.deepEqual(asked, []);
  });

  it('skips a song YouTube has no queue for', async () => {
    const good = queueFor;
    queueFor = (id) => { if (id === 'a') throw new Error('gone'); return good(id); };
    const groups = await recommend('u', [saved('a'), saved('b')]);
    assert.deepEqual(groups.map(g => g.basedOn.title), ['Saved b']);
  });

  it('fails when nothing could be fetched, and tries again next time', async () => {
    const good = queueFor;
    queueFor = () => { throw new Error('offline'); };
    await assert.rejects(recommend('u', [saved('a')]), /offline/);
    queueFor = good;
    assert.equal((await recommend('u', [saved('a')])).length, 1);
  });

  it('keeps picks for 30 minutes and reuses queues, unless refreshed', async () => {
    const songs = [saved('a')];
    const first = await recommend('u', songs);
    assert.deepEqual(await recommend('u', songs), first);
    clock += 31 * 60 * 1000;
    assert.notDeepEqual(await recommend('u', songs), first);
    assert.deepEqual(asked, ['a']);
    clock += 6 * 60 * 60 * 1000;
    await recommend('u', songs);
    assert.deepEqual(asked, ['a', 'a']);
  });

  it('drops a pick once it has been saved', async () => {
    const [group] = await recommend('u', [saved('a')]);
    const pick = group.items[0];
    const after = await recommend('u', [saved(pick.id), saved('a')]);
    assert.ok(!after.flatMap(g => g.items).some(i => i.id === pick.id));
  });
});

describe('what plays next', () => {
  it('gives the songs after a video, without the video itself', async () => {
    const { upNext } = createRecommender({ getUpNexts: async () => [track('a'), track('b'), track('c')] });
    assert.deepEqual((await upNext('a')).map(i => i.id), ['b', 'c']);
  });
});

describe('GET /api/recommendations', () => {
  let app, alice, bob;
  const original = {};
  const proto = (YTMusic.default || YTMusic).prototype;

  before(async () => {
    ({ app } = await setup());
    alice = await createUser();
    bob = await createUser();
    original.init = proto.initialize;
    original.next = proto.getUpNexts;
    proto.initialize = async () => {};
    proto.getUpNexts = async id => [track(`${id}-next`)];
  });
  after(() => {
    proto.initialize = original.init;
    proto.getUpNexts = original.next;
    cleanup();
  });

  it('requires auth', async () => {
    assert.equal((await request(app).get('/api/recommendations')).status, 401);
  });

  it('uses only the signed-in user\'s library', async () => {
    addSong(alice.user.id, { youtube_id: 'alice-song' });
    const get = user => request(app).get('/api/recommendations').set('Authorization', user.auth);
    const mine = await get(alice);
    assert.equal(mine.status, 200);
    assert.equal(mine.body.groups[0].items[0].id, 'alice-song-next');
    assert.deepEqual((await get(bob)).body, { groups: [] });
  });

  it('serves the songs that follow a video', async () => {
    const get = (videoId, auth = alice.auth) => request(app).get('/api/up-next').query({ videoId }).set('Authorization', auth);
    assert.equal((await get('abcdefghijk', '')).status, 401);
    assert.equal((await get('not a video')).status, 400);
    const res = await get('abcdefghijk');
    assert.deepEqual(res.body.items.map(i => i.id), ['abcdefghijk-next']);
  });

  it('answers 502 when YouTube Music fails', async () => {
    const carol = await createUser();
    addSong(carol.user.id, { youtube_id: 'broken' });
    proto.getUpNexts = async () => { throw new Error('blocked'); };
    const res = await request(app).get('/api/recommendations').set('Authorization', carol.auth);
    assert.equal(res.status, 502);
  });
});
