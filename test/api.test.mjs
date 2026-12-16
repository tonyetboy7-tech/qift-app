// End to end through the HTTP API in demo mode, with a real ed25519 wallet and real ML-KEM / ML-DSA
import { test, before, after } from 'node:test';
import assert from 'node:assert';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { newKeypair, signTx, b58enc, parseTx } from '../lib/solana.mjs';
import * as kem from '../lib/pq/mlkem.mjs';
import * as dsa from '../lib/pq/mldsa.mjs';
import { canon } from '../lib/seal.mjs';

const PORT = 18000 + Math.floor(Math.random() * 1000), BASE = `http://127.0.0.1:${PORT}`;
let srv, logs = '';
before(async () => {
  srv = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, QIFT_MODE: 'demo', PORT: String(PORT), DATA_DIR: 'data/test-' + PORT }, stdio: ['ignore', 'pipe', 'pipe'] });
  srv.stdout.on('data', (d) => (logs += d)); srv.stderr.on('data', (d) => (logs += d));
  for (let i = 0; i < 100 && !/gift cards ready/.test(logs); i++) await new Promise((r) => setTimeout(r, 100));
  assert.match(logs, /gift cards ready/);
});
after(async () => { srv.kill(); await new Promise((r) => setTimeout(r, 200)); (await import('node:fs')).rmSync('data/test-' + PORT, { recursive: true, force: true }); });

function client() {
  let cookie = '';
  return async (method, path, body) => {
    const r = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json', 'x-qift': '1', cookie }, body: body ? JSON.stringify(body) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    const j = await r.json(); return { ...j, http: r.status, _: j };
  };
}
async function signIn(api, kp) {
  const n = await api('POST', '/api/auth/nonce', { wallet: kp.address });
  const sig = kp.sign(new TextEncoder().encode(n.message));
  return api('POST', '/api/auth/verify', { wallet: kp.address, nonce: n.nonce, signature: b58enc(sig) });
}
async function vault(api, kp) {
  const s = kp.sign(new TextEncoder().encode(`Qift vault key v1\nWallet: ${kp.address}`));
  const seed = new Uint8Array(crypto.createHash('sha512').update(s).digest());
  const k = kem.keygen(seed);
  const r = await api('POST', '/api/vault', { ek: Buffer.from(k.publicKey).toString('base64') });
  assert.equal(r.http, 200, JSON.stringify(r));
  return k;
}
async function pay(api, kp, body) {
  const o = await api('POST', '/api/orders', body);
  assert.equal(o.http, 200, JSON.stringify(o));
  const signed = signTx(Buffer.from(o.transaction, 'base64'), kp);
  const s = await api('POST', `/api/orders/${o.id}/submit`, { signedTransaction: Buffer.from(signed).toString('base64') });
  assert.equal(s.http, 200, JSON.stringify(s));
  let cur = s;
  for (let i = 0; i < 100 && !['sealed', 'failed', 'refunded', 'refund_due', 'needs_review'].includes(cur.status); i++) { await new Promise((r) => setTimeout(r, 150)); cur = await api('GET', `/api/orders/${o.id}`); }
  return { order: o, final: cur };
}
async function openAndCheck(api, k, id) {
  const r = await api('POST', `/api/codes/${id}/open`);
  assert.equal(r.http, 200, JSON.stringify(r));
  const K = kem.decapsulate(k.secretKey, new Uint8Array(Buffer.from(r.sealed.kemCt, 'base64')));
  const key = Buffer.from(crypto.hkdfSync('sha256', Buffer.from(K), Buffer.from(id), Buffer.from('qift-seal-v1'), 32));
  const ct = Buffer.from(r.sealed.ct, 'base64'), d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(r.sealed.iv, 'base64'));
  d.setAAD(Buffer.from(id)); d.setAuthTag(ct.subarray(-16));
  const secret = JSON.parse(Buffer.concat([d.update(ct.subarray(0, -16)), d.final()]).toString());
  assert.match(secret.code, /^[A-Z0-9]{4}-/);
  const pkr = await api('GET', '/api/pq-key');
  const ok = dsa.verify(new Uint8Array(Buffer.from(pkr.publicKey, 'hex')), new TextEncoder().encode(canon(r.receipt.payload)), new Uint8Array(Buffer.from(r.receipt.signature, 'hex')), new TextEncoder().encode('qift-receipt-v1'));
  assert.ok(ok, 'receipt signature verifies');
  assert.equal(r.receipt.payload.codeHash, crypto.createHash('sha256').update(`qift-code:${id}:${secret.code}:${secret.pin}`).digest('hex'));
  const st = await api('GET', `/api/receipts/${id}/status`);
  assert.equal(st.status.state, 'opened');
  assert.ok(dsa.verify(new Uint8Array(Buffer.from(pkr.publicKey, 'hex')), new TextEncoder().encode(canon(st.status)), new Uint8Array(Buffer.from(st.signature, 'hex')), new TextEncoder().encode('qift-status-v1')));
  return secret;
}

test('full flows in demo mode', async (t) => {
  const kp = newKeypair(), api = client();
  assert.equal((await api('GET', '/api/balances')).http, 401);
  assert.equal((await api('POST', '/api/demo/faucet', { wallet: kp.address })).ok, true);
  const s = await signIn(api, kp); assert.equal(s.http, 200, JSON.stringify(s));
  const bal = await api('GET', '/api/balances'); assert.equal(bal._.SOL.ui, 5); assert.ok(bal._.USDC.ui === 500);
  const me = await api('GET', '/api/me'); assert.equal(me.fee, 0.01, 'holding 2.5M QIFT gives the 1% tier');
  const noVault = await api('POST', '/api/orders', { kind: 'card', brand: 'Steam', value: 25, token: 'SOL' });
  assert.equal(noVault.http, 409);
  const k = await vault(api, kp);

  await t.test('SOL card', async () => {
    const { final } = await pay(api, kp, { kind: 'card', brand: 'Steam', value: 25, token: 'SOL' });
    assert.equal(final.status, 'sealed', JSON.stringify(final));
    await openAndCheck(api, k, final.id);
  });
  await t.test('USDC card', async () => {
    const { final } = await pay(api, kp, { kind: 'card', brand: 'Amazon', value: 50, token: 'USDC' });
    assert.equal(final.status, 'sealed', JSON.stringify(final));
    assert.equal(final.payAmount, '50.5');
    const b = await api('GET', '/api/balances'); assert.ok(Math.abs(b._.USDC.ui - 449.5) < 1e-9, 'USDC debited ' + b._.USDC.ui);
    await openAndCheck(api, k, final.id);
  });
  await t.test('BONK card through the Jupiter route', async () => {
    const { final } = await pay(api, kp, { kind: 'card', brand: 'Netflix', value: 25, token: 'BONK' });
    assert.equal(final.status, 'sealed', JSON.stringify(final));
    await openAndCheck(api, k, final.id);
  });
  await t.test('box with provable roll', async () => {
    const clientSeed = crypto.randomBytes(16).toString('hex');
    const { order, final } = await pay(api, kp, { kind: 'box', brand: 'Roblox', token: 'WIF', clientSeed });
    assert.equal(final.status, 'sealed', JSON.stringify(final));
    assert.equal(final.box.clientSeed, clientSeed);
    assert.equal(crypto.createHash('sha256').update(final.box.serverSeed).digest('hex'), order.box.commit, 'server seed matches the commit shown before paying');
    const h = crypto.createHmac('sha256', Buffer.from(final.box.serverSeed, 'hex')).update(`${clientSeed}:${final.id}`).digest();
    assert.equal(h.readUIntBE(0, 6) / 2 ** 48, final.box.roll);
    assert.ok([10, 25, 50, 100].includes(final.value));
  });
  await t.test('a payment changed to pay less is caught on-chain and sent back', async () => {
    const o = await api('POST', '/api/orders', { kind: 'card', brand: 'Uber', value: 15, token: 'SOL' });
    assert.equal(o.http, 400, 'Uber has no $15 in our value list');
    const o2 = await api('POST', '/api/orders', { kind: 'card', brand: 'Uber', value: 25, token: 'SOL' });
    const { parseTx: pt, serializeTx } = await import('../lib/solana.mjs');
    const t0 = pt(Buffer.from(o2.transaction, 'base64'));
    const tr = t0.instructions.find((x) => t0.keys[x.programIdIndex] === '11111111111111111111111111111111');
    const off = Buffer.from(t0.message).indexOf(Buffer.from(tr.data)); // rewrite the lamports to 1000
    const msg = Buffer.from(t0.message); msg.writeBigUInt64LE(1000n, off + 4);
    const signed = signTx(serializeTx(msg, t0.signatures), kp);
    const s = await api('POST', `/api/orders/${o2.id}/submit`, { signedTransaction: Buffer.from(signed).toString('base64') });
    assert.equal(s.http, 200);
    let cur = s; for (let i = 0; i < 60 && !['refunded', 'failed', 'sealed'].includes(cur.status); i++) { await new Promise((r) => setTimeout(r, 150)); cur = await api('GET', `/api/orders/${o2.id}`); }
    assert.equal(cur.status, 'refunded', JSON.stringify(cur));
  });
  await t.test('not enough funds is explained before signing', async () => {
    const poor = newKeypair(), a2 = client();
    await signIn(a2, poor); await vault(a2, poor);
    const o = await a2('POST', '/api/orders', { kind: 'card', brand: 'Steam', value: 100, token: 'USDC' });
    assert.equal(o.http, 400); assert.match(o.error, /Not enough USDC/);
  });
  await t.test('supplier failure refunds the buyer', async () => {
    await fetch(BASE + '/sim/reloadly/sim/fail-next', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"error":"PRODUCT_UNAVAILABLE"}' });
    const before = (await api('GET', '/api/balances'))._.USDC.ui;
    const { final } = await pay(api, kp, { kind: 'card', brand: 'Spotify', value: 10, token: 'USDC' });
    let cur = final;
    for (let i = 0; i < 60 && cur.status !== 'refunded'; i++) { await new Promise((r) => setTimeout(r, 150)); cur = await api('GET', `/api/orders/${final.id}`); }
    assert.equal(cur.status, 'refunded', JSON.stringify(cur));
    const afterBal = (await api('GET', '/api/balances'))._.USDC.ui;
    assert.ok(Math.abs(afterBal - before) < 1e-9, `USDC back to ${before}, is ${afterBal}`);
  });
  await t.test('another wallet cannot open my code', async () => {
    const other = newKeypair(), a2 = client(); await signIn(a2, other);
    const mine = (await api('GET', '/api/orders'))._.find((o) => o.status === 'sealed');
    const r = await a2('POST', `/api/codes/${mine.id}/open`); assert.equal(r.http, 404);
  });
  await t.test('operator stats and buyback', async () => {
    const tok = logs.match(/Admin token for this demo run: (\w+)/)[1], h = { authorization: 'Bearer ' + tok, 'content-type': 'application/json' };
    assert.equal((await fetch(BASE + '/api/admin/stats')).status, 401);
    const st = await (await fetch(BASE + '/api/admin/stats', { headers: h })).json();
    assert.ok(st.orders.sealed >= 4 && st.feesUsd > 0, JSON.stringify(st));
    const dry = await (await fetch(BASE + '/api/admin/buyback', { method: 'POST', headers: h, body: JSON.stringify({ usd: 0.5, dry: true }) })).json();
    assert.ok(dry.dry && BigInt(dry.expectQift) > 0n, JSON.stringify(dry));
    const bb = await (await fetch(BASE + '/api/admin/buyback', { method: 'POST', headers: h, body: JSON.stringify({ usd: 0.5 }) })).json();
    assert.ok(bb.signature, JSON.stringify(bb));
    const tooMuch = await fetch(BASE + '/api/admin/buyback', { method: 'POST', headers: h, body: JSON.stringify({ usd: 9999 }) });
    assert.equal(tooMuch.status, 400);
  });
  await t.test('csrf header required', async () => {
    const r = await fetch(BASE + '/api/auth/nonce', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ wallet: kp.address }) });
    assert.equal(r.status, 403);
  });
});
