// Reloadly Gift Cards API client, with brand matching and code normalising
import { BRANDS, VALUES } from './catalog.mjs';

const ALIASES = {
  Apple: ['apple', 'app store', 'itunes'], PlayStation: ['playstation', 'psn'], Xbox: ['xbox'], 'Nintendo eShop': ['nintendo'],
  'Google Play': ['google play'], Steam: ['steam'], Amazon: ['amazon'], Netflix: ['netflix'], Spotify: ['spotify'], Roblox: ['roblox'],
  Uber: ['uber'], Airbnb: ['airbnb'], DoorDash: ['doordash'], Starbucks: ['starbucks'],
};
export class SupplierError extends Error { constructor(msg, code, retryable = false) { super(msg); this.code = code; this.retryable = retryable; } }

export function reloadlyClient({ authUrl, apiUrl, clientId, clientSecret, audience, country = 'US', overrides = {}, timeoutMs = 20000 }) {
  let tok = null, tokExp = 0, catalog = null, catalogAt = 0;
  async function token() {
    if (tok && Date.now() < tokExp) return tok;
    const r = await fetchJ(authUrl, { method: 'POST', body: { client_id: clientId, client_secret: clientSecret, grant_type: 'client_credentials', audience } }, false);
    tok = r.access_token; tokExp = Date.now() + Math.max(60, (r.expires_in || 3600) - 120) * 1000;
    return tok;
  }
  async function fetchJ(url, { method = 'GET', body } = {}, authed = true) {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const headers = { 'content-type': 'application/json', accept: authed ? 'application/com.reloadly.giftcards-v1+json' : 'application/json' };
      if (authed) headers.authorization = 'Bearer ' + (await token());
      const r = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: ctl.signal });
      const text = await r.text(); let j; try { j = JSON.parse(text); } catch { j = { message: text.slice(0, 200) }; }
      if (r.status === 401 && authed) { tok = null; }
      if (!r.ok) throw new SupplierError(j.message || `Reloadly answered ${r.status}`, j.errorCode || 'HTTP_' + r.status, r.status >= 500 || r.status === 429 || r.status === 401);
      return j;
    } catch (e) {
      if (e instanceof SupplierError) throw e;
      throw new SupplierError(e.name === 'AbortError' ? 'Reloadly timed out' : 'Could not reach Reloadly: ' + e.message, 'NETWORK', true);
    } finally { clearTimeout(t); }
  }
  async function loadCatalog(force = false) {
    if (catalog && !force && Date.now() - catalogAt < 6 * 3600e3) return catalog;
    let list = await fetchJ(`${apiUrl}/countries/${country}/products`);
    if (!Array.isArray(list)) list = list.content || [];
    const out = {};
    for (const brand of BRANDS) {
      let p = null;
      if (overrides[brand]) p = list.find((x) => x.productId === Number(overrides[brand])) || await fetchJ(`${apiUrl}/products/${overrides[brand]}`).catch(() => null);
      if (!p) {
        const al = ALIASES[brand] || [brand.toLowerCase()];
        const cands = list.filter((x) => x.status !== 'INACTIVE' && al.some((a) => (x.productName || '').toLowerCase().startsWith(a) || (x.brand?.brandName || '').toLowerCase().startsWith(a)) && (x.recipientCurrencyCode || 'USD') === 'USD');
        cands.sort((a, b) => avail(b).length - avail(a).length);
        p = cands[0] || null;
      }
      if (p) { const values = avail(p); if (values.length) out[brand] = { productId: p.productId, productName: p.productName, values, redeem: p.redeemInstruction?.concise || '' }; }
    }
    catalog = out; catalogAt = Date.now();
    return out;
  }
  function avail(p) {
    if (p.denominationType === 'RANGE') return VALUES.filter((v) => v >= (p.minRecipientDenomination ?? Infinity) && v <= (p.maxRecipientDenomination ?? -Infinity));
    return VALUES.filter((v) => (p.fixedRecipientDenominations || []).map(Number).includes(v));
  }
  async function order({ brand, value, customIdentifier }) {
    const cat = await loadCatalog(), item = cat[brand];
    if (!item || !item.values.includes(value)) throw new SupplierError(`${brand} $${value} is not available from the supplier right now`, 'NOT_AVAILABLE');
    const r = await fetchJ(`${apiUrl}/orders`, { method: 'POST', body: { productId: item.productId, countryCode: country, quantity: 1, unitPrice: value, customIdentifier, senderName: 'Qift', preOrder: false } });
    return { transactionId: r.transactionId, status: r.status, productId: item.productId, cost: r.amount, currency: r.currencyCode };
  }
  async function codes(transactionId) {
    let last;
    for (let i = 0; i < 6; i++) {
      try {
        const r = await fetchJ(`${apiUrl}/orders/transactions/${transactionId}/cards`);
        const arr = Array.isArray(r) ? r : [r];
        const c = arr.find((x) => x && (x.cardNumber || x.pinCode || x.redemptionUrl));
        if (c) return { code: c.cardNumber != null ? String(c.cardNumber) : '', pin: c.pinCode != null ? String(c.pinCode) : '', url: c.redemptionUrl || '' };
        last = new SupplierError('Supplier returned no code yet', 'NO_CODE', true);
      } catch (e) { last = e; if (!e.retryable && e.code !== 'TRANSACTION_NOT_FOUND') throw e; }
      await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
    }
    throw last;
  }
  const balance = () => fetchJ(`${apiUrl}/accounts/balance`);
  return { loadCatalog, order, codes, balance, name: 'reloadly' };
}
