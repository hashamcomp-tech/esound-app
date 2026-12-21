const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { request, setup, cleanup, createUser } = require('./helpers');

let app;

before(async () => {
  ({ app } = await setup());
});
after(cleanup);

describe('POST /api/auth/signup', () => {
  it('creates a user and returns a token', async () => {
    const res = await request(app)
      .post('/api/auth/signup')
      .send({ username: 'alice', email: 'alice@example.com', password: 'secret123' });

    assert.equal(res.status, 200);
    assert.ok(res.body.token);
    assert.equal(res.body.user.username, 'alice');
    assert.equal(res.body.user.email, 'alice@example.com');
    assert.equal(res.body.user.password_hash, undefined);
    assert.equal(jwt.verify(res.body.token, 'test-secret-that-is-at-least-32-characters-long').username, 'alice');
  });

  it('rejects missing fields', async () => {
    const res = await request(app).post('/api/auth/signup').send({ username: 'bob' });
    assert.equal(res.status, 400);
  });

  it('rejects passwords shorter than 6 characters', async () => {
    const res = await request(app)
      .post('/api/auth/signup')
      .send({ username: 'bob', email: 'bob@example.com', password: '123' });
    assert.equal(res.status, 400);
  });

  it('rejects a taken username', async () => {
    const res = await request(app)
      .post('/api/auth/signup')
      .send({ username: 'alice', email: 'other@example.com', password: 'secret123' });
    assert.equal(res.status, 409);
    assert.match(res.body.error, /username/i);
  });

  it('rejects a taken email', async () => {
    const res = await request(app)
      .post('/api/auth/signup')
      .send({ username: 'alice2', email: 'alice@example.com', password: 'secret123' });
    assert.equal(res.status, 409);
    assert.match(res.body.error, /email/i);
  });
});

describe('POST /api/auth/login', () => {
  it('logs in with username', async () => {
    const user = await createUser();
    const res = await request(app)
      .post('/api/auth/login')
      .send({ username: user.user.username, password: user.password });
    assert.equal(res.status, 200);
    assert.ok(res.body.token);
    assert.equal(res.body.user.id, user.user.id);
  });

  it('logs in with email', async () => {
    const user = await createUser();
    const res = await request(app)
      .post('/api/auth/login')
      .send({ username: user.user.email, password: user.password });
    assert.equal(res.status, 200);
    assert.equal(res.body.user.id, user.user.id);
  });

  it('rejects a wrong password', async () => {
    const user = await createUser();
    const res = await request(app)
      .post('/api/auth/login')
      .send({ username: user.user.username, password: 'wrong-password' });
    assert.equal(res.status, 401);
  });

  it('rejects an unknown user', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ username: 'nobody', password: 'secret123' });
    assert.equal(res.status, 401);
  });

  it('rejects missing credentials', async () => {
    const res = await request(app).post('/api/auth/login').send({});
    assert.equal(res.status, 400);
  });
});

describe('GET /api/auth/me', () => {
  it('returns the current user', async () => {
    const user = await createUser();
    const res = await request(app).get('/api/auth/me').set('Authorization', user.auth);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, user.user);
  });

  it('requires a token', async () => {
    const res = await request(app).get('/api/auth/me');
    assert.equal(res.status, 401);
  });

  it('rejects an invalid token', async () => {
    const res = await request(app).get('/api/auth/me').set('Authorization', 'Bearer not-a-token');
    assert.equal(res.status, 401);
  });

  it('rejects a token signed with another secret', async () => {
    const token = jwt.sign({ id: 'x', username: 'x' }, 'some-other-secret');
    const res = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);
    assert.equal(res.status, 401);
  });
});

describe('public status routes', () => {
  it('GET /api/status reports counts', async () => {
    const res = await request(app).get('/api/status');
    assert.equal(res.status, 200);
    assert.equal(res.body.status, 'ok');
    assert.equal(typeof res.body.userCount, 'number');
    assert.ok(res.body.userCount >= 1);
  });

  it('GET /api/users requires auth', async () => {
    const res = await request(app).get('/api/users');
    assert.equal(res.status, 401);
  });

  it('GET /api/users lists usernames only', async () => {
    const user = await createUser();
    const res = await request(app).get('/api/users').set('Authorization', user.auth);
    assert.equal(res.status, 200);
    assert.ok(res.body.users.includes('alice'));
    assert.ok(res.body.users.every((u) => typeof u === 'string'));
  });
});
