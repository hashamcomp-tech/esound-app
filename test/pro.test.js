const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

// Read when the server loads. Real payments, so every account can see Pro.
Object.assign(process.env, {
  PRO_PRICE_PKR: '500',
  PRO_DAYS: '30',
  FREE_SONG_LIMIT: '2',
  FREE_PLAYLIST_LIMIT: '1',
  PRO_USERS: 'owner',
  PUBLIC_URL: 'https://music.test/',
  JAZZCASH_MODE: 'production',
  JAZZCASH_MERCHANT_ID: 'MC1',
  JAZZCASH_PASSWORD: 'pass',
  JAZZCASH_INTEGRITY_SALT: 'salt123'
});
const { request, setup, cleanup, createUser, addSong } = require('./helpers');
const { secureHash } = require('../payments/jazzcash');
const { createPro, readProSettings } = require('../pro');

const DAY = 24 * 60 * 60 * 1000;
let app;
let db;

before(async () => { ({ app, db } = await setup()); });
after(cleanup);

const get = (user, url) => request(app).get(url).set('Authorization', user.auth);
const post = (user, url, body = {}) => request(app).post(url).set('Authorization', user.auth).send(body);
const checkout = async user => (await post(user, '/api/pro/checkout', { method: 'jazzcash' })).body;

const sign = (fields, salt = 'salt123') => ({ ...fields, pp_SecureHash: secureHash(fields, salt) });

// What JazzCash posts back for a checkout
function answer({ fields }, changes = {}) {
  return {
    pp_Amount: fields.pp_Amount,
    pp_AuthCode: '',
    pp_BillReference: fields.pp_BillReference,
    pp_MerchantID: fields.pp_MerchantID,
    pp_ResponseCode: '000',
    pp_ResponseMessage: 'Thank you for Using JazzCash, your transaction was successful.',
    pp_TxnCurrency: 'PKR',
    pp_TxnRefNo: fields.pp_TxnRefNo,
    ...changes
  };
}

const sendReturn = body => request(app).post('/api/payments/jazzcash/return').type('form').send(body);

const settingsFrom = values => readProSettings(name => values[name] ?? null);

describe('JazzCash signatures', () => {
  it("match the examples in JazzCash's guides", () => {
    assert.equal(
      secureHash({ pp_MerchantID: 'MER123', pp_OrderInfo: 'A48cvE28', pp_Amount: '2995' }, '0F5DD14AE2').toLowerCase(),
      'c7689cda7474eb1adcd343fd0c0b676bad0ba66361cc46db589bdb0da4c1c867'
    );
    assert.equal(
      secureHash({ pp_TxnRefNo: 'T20220203110109', pp_MerchantID: 'MC25041', pp_Password: 'sz1v4agvyf' }, '3vv9wu3a18'),
      '18494EE9B220CA4ADBE3ED5B597CCBF26E8C6F8BA205A9199A2EC8B87A2C0673'
    );
  });
});

describe('free limits', () => {
  it('stop new songs and playlists, but keep what is there', async () => {
    const user = await createUser();
    addSong(user.user.id, { youtube_id: 'aaaaaaaaaaa' });
    addSong(user.user.id);

    const download = await post(user, '/api/download', { url: 'https://youtu.be/bbbbbbbbbbb' });
    assert.equal(download.status, 402);
    assert.equal(download.body.code, 'pro_required');
    const upload = await request(app).post('/api/upload').set('Authorization', user.auth).attach('audio', Buffer.from('x'), 'x.mp3');
    assert.equal(upload.status, 402);
    const again = await post(user, '/api/download', { url: 'https://youtu.be/aaaaaaaaaaa' });
    assert.equal(again.body.alreadyExists, true);
    assert.equal((await get(user, '/api/songs')).body.count, 2);

    assert.equal((await post(user, '/api/playlists', { name: 'one' })).status, 200);
    assert.equal((await post(user, '/api/playlists', { name: 'two' })).status, 402);
  });

  it('do not apply to accounts that always have Pro', async () => {
    const owner = await createUser({ username: 'owner' });
    await post(owner, '/api/playlists', { name: 'one' });
    assert.equal((await post(owner, '/api/playlists', { name: 'two' })).status, 200);
    assert.equal((await get(owner, '/api/pro')).body.pro, true);
    assert.equal((await post(owner, '/api/pro/checkout', { method: 'jazzcash' })).status, 409);
  });
});

describe('paying', () => {
  it('needs a login and a known payment method', async () => {
    assert.equal((await request(app).post('/api/pro/checkout').send({ method: 'jazzcash' })).status, 401);
    assert.equal((await post(await createUser(), '/api/pro/checkout', { method: 'cash' })).status, 400);
  });

  it('sends a signed form for the right amount, without the salt', async () => {
    const { url, fields } = await checkout(await createUser());
    assert.equal(url, 'https://payments.jazzcash.com.pk/CustomerPortal/transactionmanagement/merchantform/');
    assert.equal(fields.pp_Amount, '50000');
    assert.equal(fields.pp_ReturnURL, 'https://music.test/api/payments/jazzcash/return');
    assert.match(fields.pp_TxnRefNo, /^T\d{19}$/);
    assert.equal(fields.pp_SecureHash, secureHash(fields, 'salt123'));
    assert.ok(!JSON.stringify(fields).includes('salt123'));
  });

  it('starts Pro once per payment, and lifts the limits', async () => {
    const user = await createUser();
    const started = await checkout(user);
    const body = sign(answer(started));

    const res = await sendReturn(body);
    assert.equal(res.status, 303);
    assert.equal(res.headers.location, `/?payment=${started.paymentId}`);
    const { pro, proUntil } = (await get(user, '/api/pro')).body;
    assert.equal(pro, true);
    assert.ok(Math.abs(proUntil - Date.now() - 30 * DAY) < 60000);
    assert.equal((await get(user, `/api/payments/${started.paymentId}`)).body.status, 'paid');

    await sendReturn(body); // Sent twice
    await sendReturn(sign(answer(started, { pp_ResponseCode: '999' }))); // A late failure
    assert.equal((await get(user, '/api/pro')).body.proUntil, proUntil);

    await post(user, '/api/playlists', { name: 'one' });
    assert.equal((await post(user, '/api/playlists', { name: 'two' })).status, 200);

    await sendReturn(sign(answer(await checkout(user)))); // Paying early adds time
    assert.equal((await get(user, '/api/pro')).body.proUntil, proUntil + 30 * DAY);
  });

  it('ignores results that JazzCash did not sign for this payment', async () => {
    const user = await createUser();
    const started = await checkout(user);
    const bad = [
      {},
      started.fields, // Our own signed request, sent back
      { ...started.fields, pp_ResponseCode: '000' },
      answer(started),
      sign(answer(started), 'wrong-salt'),
      { ...sign(answer(started, { pp_ResponseCode: '999' })), pp_ResponseCode: '000' },
      sign(answer(started, { pp_Amount: '100' })),
      sign(answer(started, { pp_TxnRefNo: 'T0000000000000000000' })),
      sign(answer(started, { pp_MerchantID: 'OTHER' }))
    ];
    for (const body of bad) {
      const res = await sendReturn(body);
      assert.equal(res.headers.location, '/?payment=unknown', JSON.stringify(body));
    }
    assert.equal((await sendReturn('pp_TxnRefNo=a&pp_TxnRefNo=b')).headers.location, '/?payment=unknown');
    assert.equal((await get(user, '/api/pro')).body.pro, false);
  });

  it('reports failed and unconfirmed payments without starting Pro', async () => {
    const user = await createUser();
    for (const [code, status] of [['112', 'failed'], ['157', 'pending']]) {
      const started = await checkout(user);
      await sendReturn(sign(answer(started, { pp_ResponseCode: code })));
      assert.equal((await get(user, `/api/payments/${started.paymentId}`)).body.status, status);
    }
    assert.equal((await get(user, '/api/pro')).body.pro, false);
  });

  it("does not show someone else's payment", async () => {
    const started = await checkout(await createUser());
    assert.equal((await get(await createUser(), `/api/payments/${started.paymentId}`)).status, 404);
  });

  it('limits how often a payment can be started', async () => {
    const user = await createUser();
    for (let i = 0; i < 10; i += 1) await checkout(user);
    assert.equal((await post(user, '/api/pro/checkout', { method: 'jazzcash' })).status, 429);
  });
});

describe('payments whose customer never came back', () => {
  // A Pro plan whose clock and connection to JazzCash the test controls
  async function lostPayment(reply) {
    const { user } = await createUser();
    const clock = { now: Date.now() };
    const asked = [];
    const pro = createPro({
      db,
      settings: readProSettings(name => process.env[name] ?? null),
      now: () => clock.now,
      fetch: async (url, options) => {
        const body = JSON.parse(options.body);
        asked.push({ url, body });
        return { ok: true, json: async () => reply(body) };
      }
    });
    const { paymentId, fields } = pro.startCheckout(db.getUserById(user.id), 'jazzcash');
    return {
      clock,
      asked: () => asked.filter(a => a.body.pp_TxnRefNo === fields.pp_TxnRefNo),
      check: () => pro.checkPending(),
      payment: () => db.getPaymentById(paymentId, user.id),
      proUntil: () => db.getUserById(user.id).pro_until
    };
  }

  const reply = code => () => sign({ pp_ResponseCode: '000', pp_PaymentResponseCode: code, pp_Status: '' });

  it('start Pro when JazzCash says they were paid', async () => {
    const lost = await lostPayment(reply('121'));
    await lost.check();
    assert.equal(lost.asked().length, 0); // Too soon to ask
    lost.clock.now += 11 * 60 * 1000;
    await lost.check();
    const [{ url, body }] = lost.asked();
    assert.equal(url, 'https://payments.jazzcash.com.pk/ApplicationAPI/API/PaymentInquiry/Inquire');
    assert.equal(body.pp_SecureHash, secureHash(body, 'salt123'));
    assert.equal(lost.payment().status, 'paid');
    assert.equal(lost.proUntil(), lost.clock.now + 30 * DAY);
  });

  it('are asked about for a day, then given up', async () => {
    const lost = await lostPayment(reply('157'));
    lost.clock.now += 60 * 60 * 1000;
    await lost.check();
    assert.equal(lost.payment().status, 'pending');
    lost.clock.now += DAY;
    await lost.check();
    assert.equal(lost.payment().status, 'failed');
    assert.equal(lost.proUntil(), null);
  });

  it('stay open if the answer is not signed or JazzCash is down', async () => {
    const forged = await lostPayment(() => ({ pp_ResponseCode: '000', pp_PaymentResponseCode: '121' }));
    const down = await lostPayment(() => { throw new Error('down'); });
    for (const lost of [forged, down]) {
      lost.clock.now += 2 * DAY;
      await lost.check();
      assert.equal(lost.payment().status, 'pending');
      assert.equal(lost.proUntil(), null);
    }
  });
});

describe('settings', () => {
  const user = { id: 'x', username: 'sam', pro_until: null };
  const complete = {
    PRO_PRICE_PKR: '500',
    FREE_SONG_LIMIT: '2',
    PUBLIC_URL: 'https://music.test',
    JAZZCASH_MERCHANT_ID: 'MC1',
    JAZZCASH_PASSWORD: 'pass',
    JAZZCASH_INTEGRITY_SALT: 'salt123'
  };

  it('keep Pro hidden and accounts unlimited until everything is set', () => {
    for (const name of Object.keys(complete)) {
      const pro = createPro({ db, settings: settingsFrom({ ...complete, JAZZCASH_MODE: 'production', [name]: null }) });
      assert.equal(pro.describe(user).available, false, name);
      assert.deepEqual(pro.limits(user), { songs: null, playlists: null });
      assert.throws(() => pro.startCheckout(user, 'jazzcash'), { status: 404 });
    }
  });

  it('show test payments to testers only', () => {
    const pro = createPro({ db, settings: settingsFrom({ ...complete, PRO_TESTERS: 'tess, tom' }) });
    assert.equal(pro.describe(user).available, false);
    assert.deepEqual(pro.limits(user), { songs: null, playlists: null });
    assert.throws(() => pro.startCheckout(user, 'jazzcash'), { status: 404 });
    const tester = { ...user, username: 'tom' };
    assert.equal(pro.describe(tester).test, true);
    assert.equal(pro.limits(tester).songs, 2);
    assert.match(pro.startCheckout(tester, 'jazzcash').url, /^https:\/\/sandbox\.jazzcash\.com\.pk\//);
  });

  it('refuse a price or mode that makes no sense', () => {
    assert.throws(() => settingsFrom({ ...complete, PRO_PRICE_PKR: '4.99' }), /PRO_PRICE_PKR/);
    assert.throws(() => settingsFrom({ ...complete, JAZZCASH_MODE: 'live' }), /JAZZCASH_MODE/);
  });
});
