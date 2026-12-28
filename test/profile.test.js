const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { request, setup, cleanup, createUser } = require('./helpers');

// A 1x1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M8AAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');

let app;
before(async () => { ({ app } = await setup()); });
after(cleanup);

describe('profile photo', () => {
  it('needs auth', async () => {
    assert.equal((await request(app).post('/api/profile/photo').attach('photo', PNG, 'a.png')).status, 401);
    assert.equal((await request(app).delete('/api/profile/photo')).status, 401);
  });

  it('accepts an image, serves it, and shows it on the account', async () => {
    const user = await createUser();
    assert.equal((await request(app).get('/api/auth/me').set('Authorization', user.auth)).body.avatar, null);

    const res = await request(app).post('/api/profile/photo').set('Authorization', user.auth).attach('photo', PNG, 'me.png');
    assert.equal(res.status, 200);
    assert.match(res.body.avatar, /^\/avatars\/[0-9a-f-]+\.png$/);

    assert.equal((await request(app).get('/api/auth/me').set('Authorization', user.auth)).body.avatar, res.body.avatar);
    const served = await request(app).get(res.body.avatar);
    assert.equal(served.status, 200);
    assert.match(served.headers['content-type'], /image\/png/);
  });

  it('replaces the old photo and deletes its file', async () => {
    const user = await createUser();
    const first = (await request(app).post('/api/profile/photo').set('Authorization', user.auth).attach('photo', PNG, 'a.png')).body.avatar;
    const second = (await request(app).post('/api/profile/photo').set('Authorization', user.auth).attach('photo', PNG, 'b.png')).body.avatar;
    assert.notEqual(first, second);
    assert.equal((await request(app).get(first)).status, 404);
    assert.equal((await request(app).get(second)).status, 200);
  });

  it('removes a photo', async () => {
    const user = await createUser();
    const url = (await request(app).post('/api/profile/photo').set('Authorization', user.auth).attach('photo', PNG, 'a.png')).body.avatar;
    const res = await request(app).delete('/api/profile/photo').set('Authorization', user.auth);
    assert.equal(res.status, 200);
    assert.equal(res.body.avatar, null);
    assert.equal((await request(app).get(url)).status, 404);
    assert.equal((await request(app).get('/api/auth/me').set('Authorization', user.auth)).body.avatar, null);
  });

  it('rejects a non-image file', async () => {
    const user = await createUser();
    const res = await request(app).post('/api/profile/photo').set('Authorization', user.auth).attach('photo', Buffer.from('hello'), 'notes.txt');
    assert.equal(res.status, 400);
  });

  it('rejects a file that is too large', async () => {
    const user = await createUser();
    const big = Buffer.alloc(6 * 1024 * 1024, 1);
    const res = await request(app).post('/api/profile/photo').set('Authorization', user.auth).attach('photo', big, { filename: 'big.png', contentType: 'image/png' });
    assert.equal(res.status, 413);
  });
});
