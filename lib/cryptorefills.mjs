// Gift cards from Cryptorefills (cryptorefills.com), paid per order in USDC on Solana.
// No account balance: Qift creates an order, sends the exact USDC from its card wallet, then reads the code.
// API: https://api.cryptorefills.com (v5 orders, v5 products, v4 prices). Field names checked against the live API
import { BRANDS, VALUES } from './catalog.mjs';

export class SupplierError extends Error {
  constructor(message, { code = 'SUPPLIER', retryable = false } = {}) { super(message); this.code = code; this.retryable = retryable; }
}

// Qift's brand names → Cryptorefills brand names (US catalog)
export const CR_BRANDS = {
  Steam: 'Steam', Amazon: 'Amazon.com', PlayStation: 'PlayStation Store', Apple: 'App Store & iTunes', Xbox: 'Xbox',
  'Nintendo eShop': 'Nintendo eShop', 'Google Play': 'Google Play', Netflix: 'Netflix', Spotify: 'Spotify', Roblox: 'Roblox',
  Uber: 'Uber', Airbnb: 'Airbnb', DoorDash: 'DoorDash', Starbucks: 'Starbucks',
};
const strip = (h) => String(h || '').replace(/<li[^>]*>/gi, '\n• ').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\n{3,}/g, '\n\n').trim().slice(0, 900);
const num = (x) => (x == null || x === '' ? null : Number(x));

export function cryptorefillsClient({ apiUrl = 'https://api.cryptorefills.com', partnerId = '', email, country = 'US', network = 'Solana', log = () => {}, timeoutMs = 20000 }) {
  async function req(method, path, body, { ip, tries = 3 } = {}) {
    for (let i = 0; ; i++) {
      const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), timeoutMs);
      let r, text;
      try {
        r = await fetch(apiUrl + path, {
          method, signal: ctl.signal,
          headers: {
            'content-type': 'application/json', accept: 'application/json', 'user-agent': 'Qift/1.0 (+gift cards on Solana)', 'x-cr-version': 'qift-1',
            ...(partnerId ? { 'x-cr-application': partnerId } : {}), ...(ip ? { 'x-forwarded-for': ip } : {}),
          },
          body: body ? JSON.stringify(body) : undefined,
        });
        text = await r.text();
      } catch (e) {
        clearTimeout(t);
        if (i + 1 < tries) { await new Promise((s) => setTimeout(s, 800 * (i + 1))); continue; }
        throw new SupplierError('Cryptorefills is not answering: ' + (e.name === 'AbortError' ? 'timed out' : e.message), { code: 'NETWORK', retryable: true });
      }
      clearTimeout(t);
      let j = null; try { j = text ? JSON.parse(text) : null; } catch {}
      if (r.ok) return j;
      if (r.status >= 500 && i + 1 < tries) { await new Promise((s) => setTimeout(s, 800 * (i + 1))); continue; }
      const detail = j?.detail || j?.message || j?.problem || (Array.isArray(j?.problems) && j.problems.map((p) => p.problem).join(', ')) || `HTTP ${r.status}`;
      throw new SupplierError(`Cryptorefills: ${detail}`, { code: j?.problem || j?.code || `HTTP_${r.status}`, retryable: r.status >= 500 || r.status === 429 });
    }
  }

  // what each Qift brand costs in USDC, per card value
  async function loadCatalog() {
    const out = {};
    await Promise.all(BRANDS.map(async (b) => {
      const crName = CR_BRANDS[b];
      try {
        const fam = await req('GET', `/v5/products/country/${country}?family_name=${encodeURIComponent(crName)}&coin=USDC&lang=en`, null, { tries: 2 });
        const br = (fam || []).find((x) => x.brand === crName);
        if (!br || br.is_out_of_stock || !br.products?.length) return;
        const values = [], cost = {}, denom = {};
        for (const v of VALUES) {
          const fixed = br.products.find((p) => !p.is_dynamic && (p.denomination === `${v} USD` || num(p.face_value?.amount?.price) === v));
          if (fixed && num(fixed.coin_amount)) { values.push(v); cost[v] = num(fixed.coin_amount); denom[v] = fixed.denomination; continue; }
          const range = br.products.find((p) => p.is_dynamic && p.range && v >= p.range.min && v <= p.range.max && (p.range.currency || 'USD') === 'USD');
          if (range) {
            const pr = await req('GET', `/v4/products/price?brand_name=${encodeURIComponent(crName)}&country_code=${country}&face_value=${v}&coin=USDC`, null, { tries: 2 }).catch(() => null);
            if (pr && num(pr.coin_amount)) { values.push(v); cost[v] = num(pr.coin_amount); denom[v] = 'range'; }
          }
        }
        if (values.length) out[b] = { values, cost, denom, crName, redeem: strip(br.rich_description?.how_to_redeem) };
      } catch (e) { log(`[cryptorefills] ${b}: ${e.message}`); }
    }));
    if (!Object.keys(out).length) throw new SupplierError('Cryptorefills returned no gift cards', { code: 'EMPTY', retryable: true });
    return out;
  }

  function orderBody(item, value) {
    const d = { brand_name: item.crName, country_code: country, denomination: item.denom[value], beneficiary_account: email };
    if (item.denom[value] === 'range') d.product_value = String(value);
    return { payment: { type: 'via', payment_via: 'USER_WALLET', coin: 'USDC', network }, deliveries: [d], lang: 'en' };
  }

  // creates an order and returns where to pay. Validates first so a bad order never gets a payment window
  async function create(item, value, { ip, ref } = {}) {
    if (!email) throw new SupplierError('CRYPTOREFILLS_EMAIL is not set', { code: 'CONFIG' });
    const body = orderBody(item, value);
    const v = await req('POST', '/v5/orders/validations', { ...body, email }, { ip });
    if (v?.problems?.length) {
      const p = v.problems.map((x) => x.problem).join(', ');
      throw new SupplierError(`Cryptorefills refused the order: ${p}`, { code: v.problems[0].problem });
    }
    const o = await req('POST', '/v5/orders', { ...body, user: { email, has_accepted_newsletter: false }, acquisition: { utm_source: 'qift' + (ref ? '-' + ref : '') } }, { ip, tries: 1 });
    const id = o?.order_id || o?.id || o?.order?.id || o?.order?.order_id;
    const payTo = o?.wallet_address || o?.payment?.wallet_address;
    const amount = num(o?.coin_amount ?? o?.payment?.coin_amount);
    const token = o?.order_token || o?.ot || o?.token || null;
    if (!id || !payTo || !amount) throw new SupplierError('Cryptorefills answered without an order id or payment address', { code: 'BAD_ORDER' });
    return { id: String(id), token, payTo, amount, coin: o?.coin || 'USDC', expiresAt: o?.expires_at || o?.expiration_date || null };
  }

  // reads an order: its state and, when done, the code
  async function get(id, token) {
    const o = await req('GET', `/v5/orders/${encodeURIComponent(id)}${token ? '?ot=' + encodeURIComponent(token) : ''}`, null, { tries: 2 });
    const state = o?.order_state || o?.state || o?.status || 'Unknown';
    const d = (o?.deliveries || [])[0] || {};
    const dl = d.deliverable || d;
    let code = dl.pin_code || dl.voucher_code || dl.code || '', pin = dl.security_code || dl.pin || '', url = dl.url || '';
    if (/^https?:\/\//i.test(code)) { url = url || code; }
    const failure = dl.failure_reason || dl.error_description || d.failure_reason || null;
    return { state, paymentState: o?.payment_state || null, deliveryState: d.delivery_state || null, code, pin, url, serial: dl.pin_serial || '', failure };
  }

  return { kind: 'cryptorefills', name: 'Cryptorefills', loadCatalog, create, get, network };
}

export const CR_DONE = 'Done';
export const CR_FAILED = new Set(['Expired', 'PaymentFailed', 'PaymentSetupFailed', 'Refunded', 'Canceled', 'Cancelled']);
export const CR_REVIEW = 'WaitingForManualAction';

// stand-in supplier for test mode on Vercel: real devnet payments, pretend gift codes, nothing to pay out
export function testSupplier() {
  const crypto = globalThis.crypto;
  const code = () => Array.from({ length: 4 }, () => Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 32]).join('')).join('-');
  return {
    kind: 'test', name: 'Qift test supplier', pays: false,
    async loadCatalog() {
      const out = {};
      for (const b of BRANDS) out[b] = { values: [...VALUES], cost: Object.fromEntries(VALUES.map((v) => [v, Math.round(v * 1.03 * 100) / 100])), denom: {}, crName: b, redeem: 'This is a test code from Qift test mode, it has no value' };
      return out;
    },
    async create() { return { id: 'test-' + Date.now().toString(36), token: null, payTo: null, amount: 0 }; },
    async get() { return { state: CR_DONE, code: 'TEST-' + code(), pin: '', url: '', failure: null }; },
  };
}
