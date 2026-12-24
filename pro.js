// The Pro plan: who has it and paying for it.
//
// Songs saved by a free account are only kept in the browser. For a Pro account
// the server keeps a copy too.
//
// Pro stays completely hidden until it is set up (see "Pro plan" in README.md).
// With test payments (JazzCash's sandbox) only the accounts listed as testers
// see it, since anyone could otherwise get Pro without paying.

const crypto = require('crypto');
const { createJazzCash } = require('./payments/jazzcash');

const DAY_MS = 24 * 60 * 60 * 1000;
const CHECK_AFTER_MS = 10 * 60 * 1000; // JazzCash asks to wait this long before asking
const GIVE_UP_AFTER_MS = DAY_MS;
const DEFAULT_PRICE_PKR = 200;
const MAX_CHECKOUTS_PER_HOUR = 10;

function wholeNumber(name, value, fallback) {
  if (value === null) return fallback;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) throw new Error(`${name} must be a whole number of at least 1, not "${value}"`);
  return number;
}

const names = value => new Set((value || '').split(',').map(name => name.trim()).filter(Boolean));

// setting(ENV_NAME, fileKey) returns a string or null
function readProSettings(setting) {
  const mode = setting('JAZZCASH_MODE', 'jazzcashMode') || 'sandbox';
  if (!['sandbox', 'production'].includes(mode)) throw new Error(`JAZZCASH_MODE must be sandbox or production, not "${mode}"`);
  return {
    price: wholeNumber('PRO_PRICE_PKR', setting('PRO_PRICE_PKR', 'proPricePkr'), DEFAULT_PRICE_PKR),
    days: wholeNumber('PRO_DAYS', setting('PRO_DAYS', 'proDays'), 30),
    alwaysPro: names(setting('PRO_USERS', 'proUsers')),
    testers: names(setting('PRO_TESTERS', 'proTesters')),
    publicUrl: (setting('PUBLIC_URL', 'publicUrl') || '').replace(/\/+$/, ''),
    mode,
    merchantId: setting('JAZZCASH_MERCHANT_ID', 'jazzcashMerchantId'),
    password: setting('JAZZCASH_PASSWORD', 'jazzcashPassword'),
    salt: setting('JAZZCASH_INTEGRITY_SALT', 'jazzcashIntegritySalt')
  };
}

// What is still missing before Pro can be sold
function missingSettings(settings) {
  const missing = [];
  if (!settings.publicUrl) missing.push('PUBLIC_URL');
  if (!settings.merchantId) missing.push('JAZZCASH_MERCHANT_ID');
  if (!settings.password) missing.push('JAZZCASH_PASSWORD');
  if (!settings.salt) missing.push('JAZZCASH_INTEGRITY_SALT');
  return missing;
}

// onPaid(userId) is called whenever a payment starts or extends Pro.
function createPro({ db, settings, fetch, now = Date.now, onPaid = () => {} }) {
  const missing = missingSettings(settings);
  const ready = missing.length === 0;
  // Payment methods by id. Another one needs the same functions as jazzcash.js.
  const providers = new Map();
  if (ready) {
    const jazzcash = createJazzCash({ ...settings, ...(fetch && { fetch }) });
    providers.set(jazzcash.id, jazzcash);
  }

  const onSaleTo = user => ready && (settings.mode === 'production' || settings.testers.has(user.username));
  const isPro = user => settings.alwaysPro.has(user.username) || (user.pro_until || 0) > now();

  // Whether the server should store this account's songs. Nobody misses out
  // unless they could also buy Pro.
  const keepsCopies = user => isPro(user) || !onSaleTo(user);

  function settle(payment, result) {
    const settled = db.settlePayment(payment.id, result, now());
    if (settled.status === 'paid' && payment.status !== 'paid') onPaid(payment.user_id);
    return settled;
  }

  function describe(user) {
    const pro = isPro(user);
    const available = onSaleTo(user);
    return {
      available,
      pro,
      proUntil: pro && !settings.alwaysPro.has(user.username) ? user.pro_until : null,
      ...(available && {
        price: settings.price,
        days: settings.days,
        test: settings.mode === 'sandbox',
        methods: [...providers.values()].map(({ id, name }) => ({ id, name }))
      })
    };
  }

  // Throws an error with a `status` for the browser if it can't be done.
  function startCheckout(user, method) {
    const refuse = (status, message) => { throw Object.assign(new Error(message), { status }); };
    if (!onSaleTo(user)) refuse(404, 'Pro is not available');
    if (settings.alwaysPro.has(user.username)) refuse(409, 'This account always has Pro');
    const provider = providers.get(method);
    if (!provider) refuse(400, 'Unknown payment method');
    const time = now();
    if (db.countPaymentsSince(user.id, time - 60 * 60 * 1000) >= MAX_CHECKOUTS_PER_HOUR) {
      refuse(429, 'Too many payment attempts. Try again in an hour.');
    }

    const payment = {
      id: crypto.randomUUID(),
      user_id: user.id,
      provider: provider.id,
      mode: settings.mode,
      reference: provider.newReference(time),
      amount: settings.price * 100,
      days: settings.days,
      created_at: time
    };
    db.addPayment(payment);
    return {
      paymentId: payment.id,
      ...provider.checkout({
        reference: payment.reference,
        amount: payment.amount,
        description: `eSound Pro ${payment.days} days`,
        returnUrl: `${settings.publicUrl}/api/payments/${provider.id}/return`,
        now: time
      })
    };
  }

  // Handles the customer coming back from the payment page. Returns the
  // payment, or null if the message is not a genuine answer about one of ours.
  function handleReturn(method, body) {
    const provider = providers.get(method);
    const result = provider && provider.readReturn(body);
    if (!result) return null;
    const payment = db.getPaymentByReference(provider.id, result.reference);
    if (!payment || payment.mode !== settings.mode) return null;
    if (result.amount !== payment.amount) {
      console.error(`Payment ${payment.reference}: got ${result.amount} paisa instead of ${payment.amount}`);
      return null;
    }
    return settle(payment, result);
  }

  // Asks about payments that have no result, such as when the customer closed
  // the page after paying.
  let checking = null;
  function checkPending() {
    if (!checking) checking = runChecks().finally(() => { checking = null; });
    return checking;
  }

  async function runChecks() {
    for (const payment of db.getPendingPayments(now() - CHECK_AFTER_MS)) {
      const provider = providers.get(payment.provider);
      if (!provider || payment.mode !== settings.mode) continue;
      let result = null;
      try {
        result = await provider.inquire(payment.reference);
      } catch (error) {
        console.error(`Could not check payment ${payment.reference}:`, error.message);
        continue; // Not an answer, so don't give up on it either
      }
      if (result && result.status !== 'pending') settle(payment, result);
      else if (now() - payment.created_at > GIVE_UP_AFTER_MS) {
        settle(payment, { status: 'failed', code: result?.code, message: 'The payment was not completed' });
      }
    }
  }

  function status() {
    if (!ready) return `Pro plan: off (not set: ${missing.join(', ')})`;
    if (settings.mode === 'sandbox') return `Pro plan: test payments, shown to ${[...settings.testers].join(', ') || 'nobody (set PRO_TESTERS)'}`;
    return `Pro plan: on, PKR ${settings.price} for ${settings.days} days`;
  }

  return { ready, isPro, keepsCopies, describe, startCheckout, handleReturn, checkPending, status };
}

module.exports = { createPro, readProSettings };
