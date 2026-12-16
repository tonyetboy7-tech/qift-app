// Local stand-in for Reloadly's Gift Cards API (auth, products, orders, redeem codes, balance)
import crypto from 'node:crypto';

const CATALOG = [
  ['Steam', 'Steam USA', [10, 25, 50, 100]], ['Amazon', 'Amazon US', [10, 25, 50, 100]], ['PlayStation', 'PlayStation Store US', [10, 25, 50, 100]],
  ['Apple', 'App Store & iTunes US', [10, 25, 50, 100]], ['Xbox', 'Xbox Live US', [10, 25, 50, 100]], ['Nintendo eShop', 'Nintendo eShop US', [10, 25, 50, 100]],
  ['Google Play', 'Google Play US', [10, 25, 50, 100]], ['Netflix', 'Netflix US', [25, 50, 100]], ['Spotify', 'Spotify US', [10, 25, 50, 100]],
  ['Roblox', 'Roblox US', [10, 25, 50, 100]], ['Uber', 'Uber US', [15, 25, 50, 100]], ['Airbnb', 'Airbnb US', [25, 50, 100]],
  ['DoorDash', 'DoorDash US', [10, 25, 50, 100]], ['Starbucks', 'Starbucks US', [10, 25, 50, 100]],
];
const rnd = (n) => { const a = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', v = crypto.randomBytes(n); return [...v].map((x) => a[x % a.length]).join(''); };

export function createReloadly({ balance = 5000 } = {}) {
  const tokens = new Set(), orders = new Map(), customIds = new Set();
  let bal = balance, nextTx = 9000, failNext = null;
  const products = CATALOG.map(([brand, name, vals], i) => ({
    productId: 100 + i, productName: name, global: false, status: 'ACTIVE', supportsPreOrder: false, senderFee: 0, senderFeePercentage: 0, discountPercentage: 2,
    denominationType: 'FIXED', recipientCurrencyCode: 'USD', senderCurrencyCode: 'USD', minRecipientDenomination: null, maxRecipientDenomination: null,
    fixedRecipientDenominations: vals, fixedSenderDenominations: vals.map((v) => v * 0.98), fixedRecipientToSenderDenominationsMap: Object.fromEntries(vals.map((v) => [v.toFixed(2), v * 0.98])),
    logoUrls: [], brand: { brandId: 50 + i, brandName: brand }, country: { isoName: 'US', name: 'United States' }, redeemInstruction: { concise: `Redeem on the ${brand} website or app`, verbose: '' },
  }));
  const auth = (h) => { const t = (h.authorization || '').replace(/^Bearer /, ''); return tokens.has(t); };
  function route(method, path, query, body, headers) {
    if (path === '/oauth/token' && method === 'POST') {
      if (!body?.client_id || !body?.client_secret || body.grant_type !== 'client_credentials') return [401, { errorCode: 'INVALID_CREDENTIALS', message: 'Invalid client credentials' }];
      const t = crypto.randomBytes(24).toString('hex'); tokens.add(t);
      return [200, { access_token: t, scope: 'developer', expires_in: 86400, token_type: 'Bearer' }];
    }
    if (path === '/sim/fail-next' && method === 'POST') { failNext = body?.error || 'PRODUCT_UNAVAILABLE'; return [200, { ok: true }]; }
    if (!auth(headers)) return [401, { timeStamp: new Date().toISOString(), message: 'Full authentication is required to access this resource', errorCode: 'UNAUTHORIZED' }];
    if (path === '/accounts/balance') return [200, { balance: bal, currencyCode: 'USD', currencyName: 'US Dollar', updatedAt: new Date().toISOString() }];
    let m;
    if ((m = path.match(/^\/countries\/([A-Z]{2})\/products$/))) return [200, products.filter((p) => p.country.isoName === m[1])];
    if (path === '/products') return [200, { content: products, totalPages: 1, totalElements: products.length, number: 0, size: products.length }];
    if ((m = path.match(/^\/products\/(\d+)$/))) { const p = products.find((x) => x.productId === +m[1]); return p ? [200, p] : [404, { errorCode: 'PRODUCT_NOT_FOUND', message: 'Product not found' }]; }
    if (path === '/orders' && method === 'POST') {
      const p = products.find((x) => x.productId === body?.productId);
      if (!p) return [404, { errorCode: 'PRODUCT_NOT_FOUND', message: 'Product not found' }];
      if (!p.fixedRecipientDenominations.includes(body.unitPrice)) return [400, { errorCode: 'INVALID_AMOUNT_FOR_PRODUCT', message: 'Invalid unit price for this product' }];
      if (body.customIdentifier && customIds.has(body.customIdentifier)) return [400, { errorCode: 'DUPLICATED_CUSTOM_IDENTIFIER', message: 'Custom identifier already used' }];
      if (failNext) { const e = failNext; failNext = null; return [400, { errorCode: e, message: 'Simulated supplier failure: ' + e }]; }
      const cost = body.unitPrice * (body.quantity || 1) * 0.98;
      if (cost > bal) return [400, { errorCode: 'INSUFFICIENT_BALANCE', message: 'Your account balance is too low for this order' }];
      bal -= cost; if (body.customIdentifier) customIds.add(body.customIdentifier);
      const transactionId = nextTx++;
      const cards = Array.from({ length: body.quantity || 1 }, () => ({ cardNumber: `${rnd(4)}-${rnd(4)}-${rnd(4)}-${rnd(4)}`, pinCode: String(crypto.randomInt(1000, 9999)) }));
      orders.set(transactionId, cards);
      return [200, { transactionId, amount: cost, discount: body.unitPrice * 0.02, currencyCode: 'USD', fee: 0, smsFee: 0, recipientEmail: body.recipientEmail || null, customIdentifier: body.customIdentifier, status: 'SUCCESSFUL', transactionCreatedTime: new Date().toISOString(), product: { productId: p.productId, productName: p.productName, countryCode: 'US', quantity: body.quantity || 1, unitPrice: body.unitPrice, totalPrice: body.unitPrice, currencyCode: 'USD', brand: p.brand } }];
    }
    if ((m = path.match(/^\/orders\/transactions\/(\d+)\/cards$/))) { const c = orders.get(+m[1]); return c ? [200, c] : [404, { errorCode: 'TRANSACTION_NOT_FOUND', message: 'Transaction not found' }]; }
    return [404, { errorCode: 'NOT_FOUND', message: 'Not found: ' + path }];
  }
  return { route, get balance() { return bal; } };
}
