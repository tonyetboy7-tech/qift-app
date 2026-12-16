// Runs Qift the way Vercel does: api/index.mjs as the handler (several separate "instances", requests
// spread across them, as on Vercel), public/ served as static files, and an Upstash-compatible REST database.
// Solana, Jupiter and Reloadly are the local stand-ins from a demo server, reached over HTTP like the real ones
import { test, before, after } from 'node:test';
import assert from 'node:assert';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { newKeypair, signTx, b58enc } from '../lib/solana.mjs';
import * as kem from '../lib/pq/mlkem.mjs';
import * as dsa from '../lib/pq/mldsa.mjs';
import { canon } from '../lib/seal.mjs';

const PA = 21000 + Math.floor(Math.random() * 500), PV = PA + 1, PR = PA + 2;
const A = `http://127.0.0.1:${PA}`, V = `http://127.0.0.1:${PV}`;
const procs = [], servers = [];
let dbCalls = 0;

// a tiny Upstash-compatible REST database
function fakeUpstash(token) {
  const kv = new Map(), lists = new Map();
  const live = (k) => { const e = kv.get(k); if (!e) return null; if (e.x && e.x < Date.now()) { kv.delete(k); return null; } return e; };
  const run = (c) => {
    const [cmd, ...a] = c; const C = String(cmd).toUpperCase();
    if (C === 'PING') return 'PONG';
    if (C === 'GET') return live(a[0])?.v ?? null;
    if (C === 'MGET') return a.map((k) => live(k)?.v ?? null);
    if (C === 'SET') { const [k, v, ...o] = a; const up = o.map(String).map((x) => x.toUpperCase()); const nx = up.includes('NX'); const ei = up.indexOf('EX'); if (nx && live(k)) return null; kv.set(k, { v: String(v), x: ei >= 0 ? Date.now() + Number(o[ei + 1]) * 1000 : 0 }); return 'OK'; }
    if (C === 'DEL') { let n = 0; for (const k of a) { if (kv.delete(k)) n++; if (lists.delete(k)) n++; } return n; }
    if (C === 'LPUSH') { const l = lists.get(a[0]) || []; for (const v of a.slice(1)) l.unshift(String(v)); lists.set(a[0], l); return l.length; }
    if (C === 'LRANGE') { const l = lists.get(a[0]) || []; const s = Number(a[1]), e = Number(a[2]); return l.slice(s, e < 0 ? l.length + e + 1 : e + 1); }
    throw new Error('unknown command ' + C);
  };
  return http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
      dbCalls++;
      if (req.headers.authorization !== 'Bearer ' + token) { res.writeHead(401); return res.end(JSON.stringify({ error: 'Unauthorized' })); }
      try { const out = run(JSON.parse(b)); res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ result: out })); }
      catch (e) { res.writeHead(400); res.end(JSON.stringify({ error: e.message })); }
    });
  });
}

// what Vercel does: static files from public/, /api/* rewritten to api/index.mjs
async function fakeVercel(env) {
  execFileSync(process.execPath, ['scripts/build-vercel.mjs']);
  Object.assign(process.env, env);
  const instances = [];
  for (let i = 0; i < 3; i++) instances.push((await import('../api/index.mjs?instance=' + i)).default);
  let next = 0;
  const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.svg': 'image/svg+xml' };
  return http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname.startsWith('/api/')) {
      // alternate between the two ways Vercel may present a rewritten request
      if (next % 2) req.url = '/api/index?__p=' + encodeURIComponent(u.pathname.slice(5)) + (u.search ? '&' + u.search.slice(1) : '');
      return instances[next++ % instances.length](req, res);
    }
    const f = path.join('public', u.pathname === '/' ? 'index.html' : u.pathname);
    if (!fs.existsSync(f)) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(fs.readFileSync(f));
  });
}

before(async () => {
  let logs = '';
  const p = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, QIFT_MODE: 'demo', PORT: String(PA), DATA_DIR: 'data/vc-a-' + PA }, stdio: ['ignore', 'pipe', 'pipe'] });
  p.stdout.on('data', (d) => (logs += d)); p.stderr.on('data', (d) => (logs += d)); procs.push(p);
  for (let i = 0; i < 300 && !/Open http/.test(logs); i++) await new Promise((r) => setTimeout(r, 100));
  const cfgA = await (await fetch(A + '/api/config')).json();
  const treasury = newKeypair();
  await fetch(A + '/sim/rpc', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'requestAirdrop', params: [treasury.address, 1e9] }) });
  const usdc = cfgA.tokens.find((t) => t.symbol === 'USDC').mint;
  const db = fakeUpstash('tok'); await new Promise((r) => db.listen(PR, r)); servers.push(db);
  const vc = await fakeVercel({
    VERCEL: '1', KV_REST_API_URL: `http://127.0.0.1:${PR}`, KV_REST_API_TOKEN: 'tok', ADMIN_TOKEN: 'admin-secret-123',
    QIFT_MODE: 'live', RELOADLY_ENV: 'live', SOLANA_RPC_URL: A + '/sim/rpc', PRICE_BASE: A + '/sim/jup', JUPITER_BASE: A + '/sim/jup',
    RELOADLY_AUTH_URL: A + '/sim/reloadly/oauth/token', RELOADLY_API_URL: A + '/sim/reloadly', RELOADLY_CLIENT_ID: 'id', RELOADLY_CLIENT_SECRET: 'secret',
    TREASURY_ADDRESS: treasury.address, TREASURY_SECRET: b58enc(new Uint8Array([...treasury.seed, ...treasury.publicKey])), USDC_MINT: usdc, JUPITER_API_KEY: 'k',
    SOURCE_URL: 'https://github.com/example/qift-app', PUBLIC_URL: V,
  });
  await new Promise((r) => vc.listen(PV, r)); servers.push(vc);
});
after(async () => {
  procs.forEach((p) => p.kill()); servers.forEach((s) => s.close());
  await new Promise((r) => setTimeout(r, 200));
  fs.rmSync('data/vc-a-' + PA, { recursive: true, force: true }); fs.rmSync('public/pq', { recursive: true, force: true });
});

function client(base) {
  let cookie = '';
  return async (method, p, body, headers = {}) => {
    const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', 'x-qift': '1', cookie, ...headers }, body: body ? JSON.stringify(body) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    return { ...(await r.json()), http: r.status };
  };
}

test('Vercel + Upstash: swaps, boxes, receipts, proof, refunds, replay protection', async () => {
  const api = client(V), kp = newKeypair();
  const h = await api('GET', '/api/health');
  assert.equal(h.ok, true, JSON.stringify(h)); assert.equal(h.store, 'upstash'); assert.equal(h.serverless, true);
  assert.equal((await fetch(V + '/')).status, 200);
  assert.equal((await fetch(V + '/pq/mlkem.mjs')).status, 200, 'post-quantum code is served as a static file');
  await client(A)('POST', '/api/demo/faucet', { wallet: kp.address });
  const cfg = await api('GET', '/api/config');
  assert.equal(cfg.mode, 'live'); assert.equal(cfg.supplierOk, true); assert.equal(cfg.source, 'https://github.com/example/qift-app');
  assert.ok(cfg.receiptKey, 'receipt key is ready on a cold instance');

  // sign in on one instance, the session works on the others
  const n = await api('POST', '/api/auth/nonce', { wallet: kp.address });
  const sig = b58enc(kp.sign(new TextEncoder().encode(n.message)));
  assert.equal((await api('POST', '/api/auth/verify', { wallet: kp.address, nonce: n.nonce, signature: sig })).http, 200);
  assert.equal((await client(V)('POST', '/api/auth/verify', { wallet: kp.address, nonce: n.nonce, signature: sig })).http, 401, 'a sign-in request works once');
  for (let i = 0; i < 3; i++) assert.equal((await api('GET', '/api/me')).wallet, kp.address);
  const seed = new Uint8Array(crypto.createHash('sha512').update(kp.sign(new TextEncoder().encode(`Qift vault key v1\nWallet: ${kp.address}`))).digest());
  const vk = kem.keygen(seed);
  await api('POST', '/api/vault', { ek: Buffer.from(vk.publicKey).toString('base64') });

  const pay = async (body) => {
    const o = await api('POST', '/api/orders', body);
    assert.equal(o.http, 200, JSON.stringify(o));
    const signed = Buffer.from(signTx(Buffer.from(o.transaction, 'base64'), kp)).toString('base64');
    let s = await api('POST', `/api/orders/${o.id}/submit`, { signedTransaction: signed });
    for (let i = 0; i < 40 && !['sealed', 'failed', 'refunded', 'refund_due'].includes(s.status); i++) { await new Promise((r) => setTimeout(r, 250)); s = await api('GET', `/api/orders/${o.id}`); }
    return { o, s, signed };
  };
  const done = [];
  for (const [token, brand, value] of [['SOL', 'Xbox', 10], ['PENGU', 'Apple', 50], ['USDC', 'Roblox', 25]]) {
    const { s, o, signed } = await pay({ kind: 'card', brand, value, token });
    assert.equal(s.status, 'sealed', token + ' ' + JSON.stringify(s));
    done.push(s);
    // sending the same signed order again is refused
    assert.equal((await api('POST', `/api/orders/${o.id}/submit`, { signedTransaction: signed })).http, 409);
  }
  // any token by its mint address: QIFT exists on the stand-in chain but isn't in this server's list
  const qiftMint = (await (await fetch(A + '/api/config')).json()).tokens.find((t) => t.symbol === 'QIFT').mint;
  const info = await api('GET', '/api/token/' + qiftMint);
  assert.equal(info.symbol, 'QIFT'); assert.equal(info.custom, true); assert.equal(info.payable, true); assert.ok(info.usdPrice > 0);
  const bal = await api('GET', '/api/balances'); assert.ok(bal.mints[qiftMint] > 0, 'balances list pasted tokens by mint');
  const anyTok = await pay({ kind: 'card', brand: 'Steam', value: 10, token: qiftMint });
  assert.equal(anyTok.s.status, 'sealed', JSON.stringify(anyTok.s)); assert.equal(anyTok.s.token, 'QIFT');
  done.push(anyTok.s);
  assert.equal((await api('GET', '/api/token/So1111111111111111111111111111111111111111x')).http >= 400, true);

  // a box, with the roll provable from the commit
  const clientSeed = crypto.randomBytes(16).toString('hex');
  const box = await pay({ kind: 'box', brand: 'Steam', token: 'WIF', clientSeed });
  assert.equal(box.s.status, 'sealed', JSON.stringify(box.s));
  assert.equal(crypto.createHash('sha256').update(box.s.box.serverSeed).digest('hex'), box.o.box.commit);

  // open a code: it decrypts with the wallet's vault key, and the receipt verifies against the published key
  const opened = await api('POST', `/api/codes/${done[0].id}/open`);
  assert.equal(opened.http, 200);
  const key = await api('GET', '/api/pq-key');
  assert.ok(dsa.verify(Buffer.from(key.publicKey, 'hex'), new TextEncoder().encode(canon(opened.receipt.payload)), Buffer.from(opened.receipt.signature, 'hex'), new TextEncoder().encode('qift-receipt-v1')));
  const st = await api('GET', `/api/receipts/${done[0].id}/status`);
  assert.equal(st.status.state, 'opened');

  // public proof lists the sealed orders with their Solana signatures
  const pr = await api('GET', '/api/proof');
  assert.equal(pr.sealed, 5); assert.equal(pr.sealedUsd, 10 + 50 + 25 + 10 + box.s.value); assert.equal(pr.recent[0].tx.length > 40, true);
  assert.equal(pr.source, 'https://github.com/example/qift-app');

  // the supplier fails after payment: live mode waits for the operator, who refunds through the admin API
  await fetch(A + '/sim/reloadly/sim/fail-next', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"error":"OUT_OF_STOCK"}' });
  const bad = await pay({ kind: 'card', brand: 'Steam', value: 10, token: 'TRUMP' });
  assert.equal(bad.s.status, 'refund_due', JSON.stringify(bad.s)); assert.equal(bad.s.refund.status, 'manual');
  const adm = (m, p) => fetch(V + p, { method: m, headers: { authorization: 'Bearer admin-secret-123' } }).then((r) => r.json());
  const stats = await adm('GET', '/api/admin/stats');
  assert.equal(stats.orders.sealed, 5); assert.equal(stats.orders.refund_due, 1);
  const mr = await fetch(V + `/api/admin/orders/${bad.s.id}/refunded`, { method: 'POST', headers: { authorization: 'Bearer admin-secret-123', 'content-type': 'application/json' }, body: JSON.stringify({ signature: 'x' }) });
  assert.equal(mr.status, 400, 'marking a refund needs a real signature');
  const rf = await adm('POST', `/api/admin/orders/${bad.s.id}/refund`);
  assert.equal(rf.status, 'refunded', JSON.stringify(rf));
  const again = await fetch(V + `/api/admin/orders/${bad.s.id}/refund`, { method: 'POST', headers: { authorization: 'Bearer admin-secret-123' } });
  assert.equal(again.status, 409, 'a refund is never sent twice');
  assert.equal((await fetch(V + '/api/admin/stats')).status, 401);

  // My codes lists everything from any instance
  const list = await api('GET', '/api/orders');
  assert.equal(Object.keys(list).filter((k) => k !== 'http').length, 6);
  assert.ok(dbCalls > 50);
});

test('Vercel: a missing database is reported plainly instead of crashing', async () => {
  const { default: h } = await import('../api/index.mjs?nodb=1');
  const saved = { u: process.env.KV_REST_API_URL, t: process.env.KV_REST_API_TOKEN };
  delete process.env.KV_REST_API_URL; delete process.env.KV_REST_API_TOKEN;
  const out = await new Promise((resolve) => {
    const res = { headers: {}, writeHead(s, hd) { this.status = s; }, end(b) { resolve({ status: this.status, body: JSON.parse(b) }); }, setHeader() {} };
    h({ url: '/api/config', method: 'GET', headers: {}, socket: {} }, res);
  });
  Object.assign(process.env, { KV_REST_API_URL: saved.u, KV_REST_API_TOKEN: saved.t });
  assert.equal(out.status, 503); assert.match(out.body.error, /Upstash/);
});
