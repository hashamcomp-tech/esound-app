const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { request, setup, cleanup } = require('./helpers');

let app;
before(async () => { ({ app } = await setup()); });
after(cleanup);

describe('the page', () => {
  for (const address of ['/', '/index.html']) {
    it(`gives every script and stylesheet a version at ${address}`, async () => {
      const res = await request(app).get(address);
      assert.equal(res.status, 200);
      assert.match(res.headers['content-type'], /html/);
      const files = [...res.text.matchAll(/(?:src|href)="([^":]+\.(?:js|css)(?:\?[^"]*)?)"/g)].map(m => m[1]);
      assert.ok(files.length >= 5);
      for (const file of files) {
        assert.match(file, /\?v=[0-9a-f]{10}$/);
        assert.equal((await request(app).get(`/${file}`)).status, 200);
      }
    });
  }
});
