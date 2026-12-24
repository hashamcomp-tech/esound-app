// JazzCash hosted checkout ("Page Redirection"). The browser posts a signed
// form to JazzCash, the customer pays there, and JazzCash sends the browser
// back to us with a signed result. PINs never reach this server.

const crypto = require('crypto');

const HOSTS = {
  sandbox: 'https://sandbox.jazzcash.com.pk',
  production: 'https://payments.jazzcash.com.pk'
};
const CHECKOUT_PATH = '/CustomerPortal/transactionmanagement/merchantform/';
const INQUIRY_PATH = '/ApplicationAPI/API/PaymentInquiry/Inquire';
const CHECKOUT_LIFETIME_MS = 60 * 60 * 1000;

const PAID = new Set(['000', '121']);
// No final answer yet: waiting for the customer, or JazzCash timed out and the
// money may still have moved. These are asked about again later.
const UNDECIDED = new Set(['058', '124', '134', '157', '199', '210', '403']);

// HMAC-SHA256 over the non-empty pp fields, in order of their names.
function secureHash(fields, salt) {
  const values = Object.keys(fields)
    .filter(name => name.startsWith('pp') && name !== 'pp_SecureHash' && fields[name] !== '' && fields[name] != null)
    .sort()
    .map(name => fields[name]);
  return crypto.createHmac('sha256', salt).update([salt, ...values].join('&'), 'utf8').digest('hex').toUpperCase();
}

function isSigned(fields, salt) {
  if (!fields || typeof fields !== 'object') return false;
  if (!Object.values(fields).every(value => value == null || typeof value === 'string')) return false;
  const given = Buffer.from(String(fields.pp_SecureHash || '').toUpperCase());
  const expected = Buffer.from(secureHash(fields, salt));
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

// yyyyMMddHHmmss in Pakistan, which is UTC+5 all year
function timestamp(ms) {
  return new Date(ms + 5 * 60 * 60 * 1000).toISOString().replace(/\D/g, '').slice(0, 14);
}

function statusOf(code) {
  if (PAID.has(code)) return 'paid';
  return UNDECIDED.has(code) ? 'pending' : 'failed';
}

function createJazzCash({ mode, merchantId, password, salt, fetch = globalThis.fetch }) {
  const host = HOSTS[mode];

  return {
    id: 'jazzcash',
    name: 'JazzCash',

    // At most 20 letters and digits, and never used twice
    newReference: now => `T${timestamp(now)}${crypto.randomInt(1e5).toString().padStart(5, '0')}`,

    // The form the browser has to post. `amount` is in paisa.
    checkout({ reference, amount, description, returnUrl, now }) {
      const fields = {
        pp_Version: '1.1',
        pp_TxnType: 'MWALLET',
        pp_Language: 'EN',
        pp_MerchantID: merchantId,
        pp_SubMerchantID: '',
        pp_Password: password,
        pp_BankID: 'TBANK',
        pp_ProductID: 'RETL',
        pp_TxnRefNo: reference,
        pp_Amount: String(amount),
        pp_TxnCurrency: 'PKR',
        pp_TxnDateTime: timestamp(now),
        pp_BillReference: reference,
        // JazzCash refuses < > * = % / : ' " { } here
        pp_Description: description.replace(/[^\w .-]/g, ''),
        pp_TxnExpiryDateTime: timestamp(now + CHECKOUT_LIFETIME_MS),
        pp_ReturnURL: returnUrl
      };
      return { url: host + CHECKOUT_PATH, fields: { ...fields, pp_SecureHash: secureHash(fields, salt) } };
    },

    // Reads what JazzCash sent back through the browser. Returns null unless
    // JazzCash signed it for this merchant.
    readReturn(body) {
      if (!isSigned(body, salt) || body.pp_MerchantID !== merchantId) return null;
      if (!body.pp_TxnRefNo || !body.pp_ResponseCode || body.pp_TxnCurrency !== 'PKR') return null;
      return {
        reference: body.pp_TxnRefNo,
        amount: Number(body.pp_Amount),
        status: statusOf(body.pp_ResponseCode),
        code: body.pp_ResponseCode,
        message: body.pp_ResponseMessage || ''
      };
    },

    // Asks JazzCash how a payment ended, for customers who never came back.
    // Returns null when there is no answer that can be trusted.
    async inquire(reference) {
      const fields = { pp_TxnRefNo: reference, pp_MerchantID: merchantId, pp_Password: password };
      const res = await fetch(host + INQUIRY_PATH, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...fields, pp_SecureHash: secureHash(fields, salt) }),
        signal: AbortSignal.timeout(20000)
      });
      if (!res.ok) throw new Error(`JazzCash answered ${res.status}`);
      const answer = await res.json();
      // pp_ResponseCode is about the question, pp_PaymentResponseCode about the payment
      if (!answer || answer.pp_ResponseCode !== '000' || !answer.pp_PaymentResponseCode) return null;
      if (!isSigned(answer, salt)) throw new Error('JazzCash sent an answer with a wrong signature');
      if (answer.pp_TxnRefNo && answer.pp_TxnRefNo !== reference) throw new Error('JazzCash answered about another payment');
      return {
        status: statusOf(answer.pp_PaymentResponseCode),
        code: answer.pp_PaymentResponseCode,
        message: answer.pp_PaymentResponseMessage || ''
      };
    }
  };
}

module.exports = { createJazzCash, secureHash };
