const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { request, setup, cleanup, createUser } = require('./helpers');
const { describeBrowser } = require('../analytics');

let app, db, owner;
before(async () => {
  ({ app, db } = await setup());
  owner = await createUser(); // The oldest account
});
after(cleanup);

const PHONE = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';
const call = (method, path, user, body) => request(app)[method](path).set('Authorization', user.auth).set('User-Agent', PHONE).send(body);
const privacy = (user, body) => call('put', '/api/privacy', user, body);
const send = (user, body) => call('post', '/api/events', user, body);
const report = async () => (await call('get', '/api/analytics', owner)).body;
const person = async user => (await report()).people.find(p => p.username === user.user.username);

describe('usage analytics', () => {
  it('requires auth, and shows the report only to the owner', async () => {
    for (const path of ['/api/privacy', '/api/analytics']) assert.equal((await request(app).get(path)).status, 401);
    assert.equal((await request(app).post('/api/events').send({ type: 'open' })).status, 401);
    const other = await createUser();
    assert.equal((await call('get', '/api/analytics', other)).status, 403);
    assert.equal((await call('get', '/api/privacy', other)).body.owner, false);
    assert.equal((await call('get', '/api/analytics', owner)).status, 200);
    assert.equal((await call('get', '/api/privacy', owner)).body.owner, true);
  });

  it('records nothing before the terms are agreed to', async () => {
    const user = await createUser();
    assert.equal((await send(user, { type: 'play', title: 'Song' })).status, 204);
    await request(app).post('/api/auth/login').send({ username: user.user.username, password: user.password });
    const { lastSeen, answered, agreed } = await person(user);
    assert.deepEqual({ lastSeen, answered, agreed }, { lastSeen: null, answered: false, agreed: false });
    assert.equal((await privacy(user, { location: 'exact' })).status, 409);
  });

  it('records from signup for people who agree there', async () => {
    const user = await createUser({ acceptTerms: true });
    assert.deepEqual((await call('get', '/api/privacy', user)).body, {
      answered: true, usageData: true, location: null, locationAsked: false, owner: false
    });
    await send(user, { type: 'play', title: 'Unique song', artist: 'Band' });
    await send(user, { type: 'play', title: 'Unique song', artist: 'Band' });
    const { plays, device } = await person(user);
    assert.deepEqual({ plays, device }, { plays: 2, device: 'Chrome on Android' });
    const { topSongs, recent } = await report();
    assert.deepEqual(topSongs[0], { title: 'Unique song', artist: 'Band', plays: 2 });
    assert.ok(recent.some(e => e.username === user.user.username && e.type === 'signup'));
  });

  it('stores a location only as precisely as chosen', async () => {
    const user = await createUser({ acceptTerms: true });
    const spot = { type: 'location', latitude: 12.3456789, longitude: -45.6789123, accuracy: 9.6 };
    assert.equal((await send(user, spot)).status, 403);

    await privacy(user, { location: 'approximate' });
    await send(user, spot);
    let { at, ...place } = (await person(user)).place;
    assert.deepEqual(place, { latitude: 12.3, longitude: -45.7, choice: 'approximate' });

    await privacy(user, { location: 'exact' });
    await send(user, spot);
    ({ at, ...place } = (await person(user)).place);
    assert.deepEqual(place, { latitude: 12.34568, longitude: -45.67891, choice: 'exact', accuracy: 10 });

    await privacy(user, { location: 'off' });
    assert.equal((await person(user)).place, null);
    assert.equal((await send(user, spot)).status, 403);
  });

  it('deletes everything when usage data is turned off', async () => {
    const user = await createUser({ acceptTerms: true });
    await send(user, { type: 'open', language: 'en' });
    const res = await privacy(user, { usageData: false });
    assert.equal(res.body.usageData, false);
    assert.equal(res.body.answered, true);
    await send(user, { type: 'open' });
    assert.equal((await person(user)).lastSeen, null);
  });

  it('rejects bad input', async () => {
    const user = await createUser({ acceptTerms: true });
    await privacy(user, { location: 'exact' });
    for (const body of [{}, { type: 'constructor' }, { type: 'signin' }, { type: 'play' }, { type: 'location', latitude: 91, longitude: 0 }, { type: 'location' }]) {
      assert.equal((await send(user, body)).status, 400, JSON.stringify(body));
    }
    assert.equal((await privacy(user, { location: 'everywhere' })).status, 400);
    assert.equal((await privacy(user, { usageData: 'yes' })).status, 400);
  });

  it('removes old events', async () => {
    const user = await createUser({ acceptTerms: true });
    db.deleteEvents(user.user.id);
    db.addEvent({ user_id: user.user.id, type: 'open', at: 1000, device: '', details: '{}' });
    db.deleteEventsBefore(2000);
    assert.equal((await person(user)).lastSeen, null);
  });

  it('names common browsers', () => {
    assert.equal(describeBrowser('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'), 'Safari on iPhone');
    assert.equal(describeBrowser('okhttp/4.12'), 'Unknown device');
  });

  it('serves the terms', async () => {
    const res = await request(app).get('/terms.html');
    assert.equal(res.status, 200);
    assert.match(res.text, /privacy notice/);
  });
});
