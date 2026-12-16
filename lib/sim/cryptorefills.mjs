// Local stand-in for the Cryptorefills API (tests only). Orders are paid on the local chain: an order turns Done
// once its payment address holds the USDC it asked for. Shapes follow the live API
import crypto from 'node:crypto';
import { ata, b58enc } from '../solana.mjs';
import { CR_BRANDS } from '../cryptorefills.mjs';

export function createCryptorefills(chain, usdcMint) {
  const orders = new Map(), MARKUP = 1.039;
  let failNext = null;
  const fixed = { Netflix: [15, 20, 25, 30, 40, 50, 60, 100], Xbox: [5, 10, 15, 20, 25, 50, 60, 100], 'Nintendo eShop': [10, 20, 35, 50, 70] };
  const outOfStock = new Set(['Spotify']);
  const code = () => Array.from({ length: 4 }, () => crypto.randomBytes(3).toString('hex').toUpperCase().slice(0, 4)).join('-');

  function family(name) {
    if (!Object.values(CR_BRANDS).includes(name)) return [];
    const f = fixed[name];
    const products = outOfStock.has(name) ? [] : f
      ? f.map((v) => ({ product_id: crypto.randomUUID(), is_dynamic: false, denomination: `${v} USD`, coin_amount: (v * MARKUP).toFixed(2), coin: 'USDC', face_value: { currency_code: 'USD', amount: { type: 'fixed', price: String(v) } } }))
      : [{ product_id: crypto.randomUUID(), is_dynamic: true, range: { min: 5, max: 500, currency: 'USD' }, coin: 'USDC' }];
    return [{ country_code: 'US', kind: 'giftcard', family: name, brand: name, is_out_of_stock: outOfStock.has(name), products, rich_description: { how_to_redeem: `<ol><li>Open ${name}</li><li>Enter the code</li></ol>` } }];
  }
  const priceOf = (d) => {
    const f = fixed[d.brand_name];
    const v = d.denomination === 'range' ? Number(d.product_value) : Number(String(d.denomination).split(' ')[0]);
    if (outOfStock.has(d.brand_name) || !Object.values(CR_BRANDS).includes(d.brand_name)) return { problem: 'NOT_AVAILABLE_PRODUCT' };
    if (f && !f.includes(v)) return { problem: 'NOT_AVAILABLE_PRODUCT' };
    return { amount: Math.round(v * MARKUP * 100) / 100 };
  };
  const paid = (o) => { const a = ata(o.wallet_address, usdcMint); const acc = chain.st.tokens.get(a); return acc && acc.amount >= BigInt(Math.round(o.coin_amount * 1e6)); };

  function route(method, p, q, body) {
    if (method === 'POST' && p === '/sim/fail-next') { failNext = body?.state || 'Expired'; return [200, { ok: true }]; }
    let m;
    if (method === 'GET' && (m = p.match(/^\/v5\/products\/country\/([A-Z]{2})$/))) return q.family_name ? [200, family(q.family_name)] : [400, null];
    if (method === 'GET' && p === '/v4/products/price') { const v = Number(q.face_value); return [200, { coin_amount: (v * MARKUP).toFixed(2), coin: 'USDC', is_dynamic: true }]; }
    if (method === 'POST' && p === '/v5/orders/validations') {
      const problems = (body.deliveries || []).map(priceOf).filter((x) => x.problem).map((x) => ({ problem: x.problem }));
      if (body.payment?.network !== 'Solana' || body.payment?.coin !== 'USDC') problems.push({ problem: 'UNSUPPORTED_PROTOCOL_COIN_COMBINATION' });
      return [200, { coin: 'USDC', problems, deliveries: [] }];
    }
    if (method === 'POST' && p === '/v5/orders') {
      const d = body.deliveries[0], pr = priceOf(d);
      if (pr.problem) return [400, { status: 400, detail: pr.problem }];
      if (!body.user?.email) return [400, { status: 400, detail: 'user email required' }];
      const id = 'ord_' + crypto.randomBytes(6).toString('hex'), token = crypto.randomBytes(12).toString('hex');
      const o = { id, token, wallet_address: b58enc(crypto.randomBytes(32)), coin_amount: pr.amount, created: Date.now(), state: 'WaitingForPayment', d, fail: failNext };
      failNext = null; orders.set(id, o);
      return [200, { order_id: id, order_token: token, wallet_address: o.wallet_address, coin_amount: String(o.coin_amount), coin: 'USDC', order_state: 'WaitingForPayment', payment_state: 'PaymentRequested' }];
    }
    if (method === 'GET' && (m = p.match(/^\/v5\/orders\/([^/]+)$/))) {
      const o = orders.get(m[1]);
      if (!o) return [404, { status: 404, detail: 'not found' }];
      if (q.ot !== o.token) return [403, { status: 403, detail: 'forbidden' }];
      if (o.state === 'WaitingForPayment' && paid(o)) { o.state = o.fail || 'Done'; if (o.state === 'Done') o.code = code(); }
      return [200, { order_state: o.state, payment_state: o.state === 'WaitingForPayment' ? 'PaymentRequested' : 'PaymentReceived', deliveries: [{ delivery_state: o.state === 'Done' ? 'Completed' : 'Created', deliverable: { pin_code: o.code || null, security_code: o.code ? '1234' : null, brand_name: o.d.brand_name, failure_reason: o.state === 'Done' || o.state === 'WaitingForPayment' ? null : 'simulated failure' } }] }];
    }
    return [404, { status: 404, detail: 'not found' }];
  }
  return { route, orders };
}
