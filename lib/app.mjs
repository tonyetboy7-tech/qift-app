// Qift API: one request handler used by server.mjs (your own computer) and api/index.mjs (Vercel)
import crypto from 'node:crypto';
import { createQift, UserError } from './qift.mjs';
import { isAddress } from './solana.mjs';

export const SEC = {
  'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: https:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY', 'permissions-policy': 'camera=(), microphone=(), geolocation=()',
};
export function send(res, status, body, headers = {}) {
  const isBuf = Buffer.isBuffer(body), data = isBuf ? body : JSON.stringify(body);
  res.writeHead(status, { ...SEC, 'content-type': isBuf ? headers['content-type'] : 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(data);
}
export async function readBody(req, limit = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let n = 0; const chunks = [];
    req.on('data', (c) => { n += c.length; if (n > limit) { reject(new UserError('Request too large', 413)); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { if (!n) return resolve({}); try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new UserError('Request body must be JSON')); } });
    req.on('error', reject);
  });
}
const cookies = (req) => Object.fromEntries((req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).filter((x) => x[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));

export function createApp({ cfg, store, log = console.log, demoTokens = null, sim = null }) {
  const q = createQift(cfg, store, { log });
  const secure = cfg.publicUrl.startsWith('https://');
  const setSession = (token, maxAge) => `qs=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;

  // startup work, done once per server (or per warm Vercel instance), cached in the store between instances
  let readyP = null;
  function ready() {
    if (!readyP) readyP = (async () => {
      await q.initSigner();
      await q.initTokens(demoTokens);
      await q.loadCatalog({ fresh: !cfg.serverless });
    })().catch((e) => { log('startup check failed: ' + e.message); setTimeout(() => { readyP = null; }, cfg.serverless ? 0 : 30e3); });
    return readyP;
  }

  const buckets = new Map();
  function limited(key, max, perMs) {
    const t = Date.now(), b = buckets.get(key) || { n: 0, t };
    if (t - b.t > perMs) { b.n = 0; b.t = t; }
    b.n++; buckets.set(key, b);
    if (buckets.size > 50000) buckets.clear();
    return b.n > max;
  }

  const routes = [];
  const on = (method, pattern, fn, opts = {}) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), fn, ...opts });
  const need = (wallet) => { if (!wallet) throw new UserError('Connect your wallet first', 401, 'auth'); return wallet; };

  on('GET', '/api/health', async () => {
    const db = await store.ping().then(() => 'ok', (e) => e.message);
    return { ok: db === 'ok', mode: cfg.mode, store: store.kind, database: db, serverless: !!cfg.serverless };
  }, { raw: true });
  on('GET', '/api/config', async () => q.publicConfig());
  on('GET', '/api/prices', async () => q.prices());
  on('GET', '/api/proof', async () => q.proof());
  on('GET', '/api/token/:mint', async ({ params }) => q.tokenInfo(decodeURIComponent(params.mint)), { limit: [30, 60e3] });
  on('GET', '/api/pq-key', async () => ({ publicKey: q.signer.publicKey, fingerprint: q.signer.fingerprint, alg: 'ML-DSA-65' }));
  on('POST', '/api/auth/nonce', async ({ body }) => q.nonce(body.wallet), { raw: true });
  on('POST', '/api/auth/verify', async ({ body, res }) => {
    const token = await q.login(body.wallet, body.nonce, body.signature);
    res.setHeader('set-cookie', setSession(token, 7 * 86400));
    return { wallet: body.wallet, vault: (await q.vault(body.wallet))?.fp || null };
  }, { raw: true });
  on('POST', '/api/auth/logout', async ({ token, res }) => { await q.logout(token); res.setHeader('set-cookie', setSession('', 0)); return { ok: true }; }, { raw: true });
  on('GET', '/api/me', async ({ wallet }) => {
    if (!wallet) return { wallet: null };
    const t = await q.tier(wallet).catch(() => ({ qift: 0, fee: 0.015 }));
    return { wallet, vault: (await q.vault(wallet))?.fp || null, ...t };
  });
  on('POST', '/api/vault', async ({ wallet, body }) => ({ fingerprint: await q.setVault(need(wallet), body.ek) }), { raw: true });
  on('GET', '/api/balances', async ({ wallet }) => q.balances(need(wallet)));
  on('GET', '/api/orders', async ({ wallet }) => q.listOrders(need(wallet)));
  on('POST', '/api/orders', async ({ wallet, body }) => q.createOrder(need(wallet), body), { limit: [20, 60e3] });
  on('GET', '/api/orders/:id', async ({ wallet, params }) => q.getOrder(need(wallet), params.id));
  on('POST', '/api/orders/:id/submit', async ({ wallet, params, body }) => q.submit(need(wallet), params.id, body.signedTransaction));
  on('POST', '/api/codes/:id/open', async ({ wallet, params }) => q.openCode(need(wallet), params.id), { raw: true });
  on('GET', '/api/receipts/:id/status', async ({ params }) => q.status(params.id), { raw: true });
  const ADMIN = process.env.ADMIN_TOKEN || (cfg.mode === 'demo' ? crypto.randomBytes(12).toString('hex') : '');
  const admin = (req) => { const h = req.headers.authorization || ''; if (!ADMIN || h.length !== ADMIN.length + 7 || !crypto.timingSafeEqual(Buffer.from(h), Buffer.from('Bearer ' + ADMIN))) throw new UserError('Admin token required', 401, 'admin'); };
  on('GET', '/api/admin/stats', async ({ req }) => { admin(req); const b = await q.supplier.balance().catch((e) => ({ error: e.message })); return { ...(await q.stats()), supplierBalance: b }; });
  on('GET', '/api/admin/orders', async ({ req, query }) => { admin(req); return q.adminOrders(query.status); });
  on('POST', '/api/admin/orders/:id/refund', async ({ req, params }) => { admin(req); return q.refundNow(params.id); });
  on('POST', '/api/admin/orders/:id/refunded', async ({ req, params, body }) => { admin(req); return q.markRefunded(params.id, body.signature); });
  on('POST', '/api/admin/buyback', async ({ req, body }) => { admin(req); return q.buyback(body.usd, { dry: !!body.dry }); });
  if (sim) {
    on('POST', '/api/demo/faucet', async ({ body }) => {
      const w = body.wallet; if (!isAddress(w)) throw new UserError('Bad wallet address');
      if (Date.now() - (sim.faucet.get(w) || 0) < 10e3) throw new UserError('The demo faucet already topped up this wallet, wait a few seconds', 429);
      sim.faucet.set(w, Date.now());
      sim.chain.airdrop(w, 5e9);
      for (const t of demoTokens) if (t.kind !== 'sol') {
        const usd = t.symbol === 'QIFT' ? 100 : t.symbol === 'USDC' ? 500 : 300;
        sim.chain.mintTo(w, t.mint, BigInt(Math.round(usd / t.usdPrice * 10 ** t.decimals)));
      }
      return { ok: true };
    });
  }

  function upstreamMessage(e) {
    const m = String(e.message || '');
    if (/Database/i.test(m)) return 'Qift\'s database isn\'t answering, try again in a moment';
    if (/RPC|Solana/i.test(m)) return 'Solana is slow to answer right now, try again in a moment';
    if (/Jupiter/i.test(m)) return 'Jupiter could not price this swap right now, try again or pick another token';
    if (/Reloadly|supplier/i.test(m)) return 'The gift card supplier is not answering, try again shortly';
    return 'Something went wrong on our side, nothing was charged';
  }

  // handles one /api/ request. ip is the caller's address
  async function handle(req, res, ip = 'x') {
    const url = new URL(req.url, 'http://x'), p = url.pathname;
    try {
      if (limited('ip:' + ip, 300, 60e3)) throw new UserError('Too many requests, slow down for a minute', 429, 'rate');
      if (req.method === 'POST' && req.headers['x-qift'] !== '1' && !p.startsWith('/api/admin/')) throw new UserError('Missing request header', 403, 'csrf');
      const r = routes.find((x) => x.method === req.method && x.re.test(p));
      if (!r) throw new UserError('Not found', 404, 'not_found');
      const params = p.match(r.re).groups || {};
      const body = req.method === 'POST' ? await readBody(req) : {};
      if (!r.raw) await ready();
      else if (p !== '/api/health') await q.initSigner();
      const token = cookies(req).qs, wallet = await q.session(token);
      if (r.limit && limited(r.method + p + (wallet || ip), ...r.limit)) throw new UserError('Too many requests, wait a minute', 429, 'rate');
      const out = await r.fn({ req, res, body, params, token, wallet, query: Object.fromEntries(url.searchParams) });
      send(res, 200, out);
    } catch (e) {
      if (e instanceof UserError) return send(res, e.status, { error: e.message, code: e.code });
      const ref = crypto.randomBytes(4).toString('hex');
      log(`[error ${ref}] ${req.method} ${p}`, e.stack || e.message);
      send(res, 502, { error: upstreamMessage(e) + ` (ref ${ref})`, code: 'upstream' });
    }
  }
  return { q, handle, ready, adminToken: ADMIN };
}
