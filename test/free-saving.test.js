// Songs of free accounts: the browser keeps them and the server doesn't.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');

const fakeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'esound-free-'));
fs.writeFileSync(path.join(fakeDir, 'yt-dlp'), `#!/bin/sh
case "$*" in *--dump-single-json*)
  [ -e "${fakeDir}/fail" ] && exit 1
  echo '{"url":"http://127.0.0.1:9/x","title":"Looked up","uploader":"Artist","duration":200}'; exit;;
esac
while [ "$1" != "--output" ]; do shift; done
echo "server copy" > "$(echo "$2" | sed 's/%(ext)s/mp3/')"
`, { mode: 0o755 });
Object.assign(process.env, {
  YTDLP_PATH: path.join(fakeDir, 'yt-dlp'),
  PUBLIC_URL: 'https://music.test',
  PRO_USERS: 'owner',
  JAZZCASH_MODE: 'production',
  JAZZCASH_MERCHANT_ID: 'MC1',
  JAZZCASH_PASSWORD: 'pass',
  JAZZCASH_INTEGRITY_SALT: 'salt123'
});
const { request, setup, cleanup, createUser } = require('./helpers');
const { secureHash } = require('../payments/jazzcash');

let app, db, downloadsDir;
let counter = 0;
before(async () => { ({ app, db, downloadsDir } = await setup()); });
after(() => { cleanup(); fs.rmSync(fakeDir, { recursive: true, force: true }); });

const post = (user, url, body = {}) => request(app).post(url).set('Authorization', user.auth).send(body);
const save = async (user, id = `video${String(counter += 1).padStart(6, '0')}`) =>
  (await post(user, '/api/download', { url: `https://youtu.be/${id}` })).body.song;
const hasFile = song => fs.existsSync(path.join(downloadsDir, song.filename));

async function until(user, song, check) {
  for (let i = 0; i < 100; i += 1) {
    const row = db.getSongById(song.id, user.user.id);
    if (check(row)) return row;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('Gave up waiting');
}

async function pay(user) {
  const { fields } = (await post(user, '/api/pro/checkout', { method: 'jazzcash' })).body;
  const answer = {
    pp_Amount: fields.pp_Amount,
    pp_MerchantID: 'MC1',
    pp_ResponseCode: '000',
    pp_TxnCurrency: 'PKR',
    pp_TxnRefNo: fields.pp_TxnRefNo
  };
  return request(app).post('/api/payments/jazzcash/return').type('form').send({ ...answer, pp_SecureHash: secureHash(answer, 'salt123') });
}

describe('saving on a free account', () => {
  it('lists the song with its details, without a file on the server', async () => {
    const user = await createUser();
    const song = await save(user);
    assert.equal(song.status, 'browser');
    await until(user, song, row => row.title === 'Looked up');
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(db.getSongById(song.id, user.user.id).status, 'browser');
    assert.equal(hasFile(song), false);
    assert.deepEqual(fs.readdirSync(downloadsDir), []);
  });

  it('can be tried again after a failure, still without a file', async () => {
    const user = await createUser();
    fs.writeFileSync(path.join(fakeDir, 'fail'), '');
    const song = await save(user);
    await until(user, song, row => row.status === 'failed');
    fs.rmSync(path.join(fakeDir, 'fail'));
    assert.equal((await post(user, `/api/songs/${song.id}/retry`)).body.song.status, 'browser');
    await until(user, song, row => row.title === 'Looked up');
    assert.equal(hasFile(song), false);
  });

  it('has no cloud sync to turn on', async () => {
    const user = await createUser();
    const settings = await request(app).get('/api/settings').set('Authorization', user.auth);
    assert.deepEqual(settings.body, { cloudSync: false, cloudSyncAvailable: false });
    const res = await request(app).put('/api/settings').set('Authorization', user.auth).send({ cloudSync: true });
    assert.equal(res.status, 402);
  });

  it('refuses uploads, which only the server could keep', async () => {
    const user = await createUser();
    const res = await request(app).post('/api/upload').set('Authorization', user.auth).attach('audio', Buffer.from('x'), 'x.mp3');
    assert.equal(res.status, 402);
  });
});

describe('saving with Pro', () => {
  it('copies earlier songs to the server after paying, then keeps new ones', async () => {
    const user = await createUser();
    const other = await createUser();
    const earlier = [await save(user), await save(user), await save(user)];
    const theirs = await save(other);

    await pay(user);
    for (const song of earlier) {
      await until(user, song, row => row.status === 'ready');
      assert.equal(hasFile(song), true);
    }
    const later = await save(user);
    assert.equal(later.status, 'saving');
    await until(user, later, row => row.status === 'ready');
    assert.equal(db.getSongById(theirs.id, other.user.id).status, 'browser');

    // The songs stay when Pro ends, and new ones go to the browser again
    new Database(process.env.ESOUND_DB_PATH).prepare('UPDATE users SET pro_until = 1 WHERE id = ?').run(user.user.id);
    assert.equal((await save(user)).status, 'browser');
    assert.equal(hasFile(earlier[0]), true);
  });

  it('copies nothing after paying if cloud sync was turned off', async () => {
    const user = await createUser();
    await request(app).put('/api/settings').set('Authorization', user.auth).send({ cloudSync: false });
    const song = await save(user);
    await until(user, song, row => row.title === 'Looked up');
    await pay(user);
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(db.getSongById(song.id, user.user.id).status, 'browser');
    assert.equal((await save(user)).status, 'browser');
  });

  it('keeps songs of accounts that always have Pro', async () => {
    assert.equal((await save(await createUser({ username: 'owner' }))).status, 'saving');
  });
});
