// Runs a server in "test" mode (the devnet + Reloadly sandbox setup) pointed at the local stand-ins,
// so the exact code that talks to real devnet RPC, Jupiter and Reloadly over HTTP is exercised
import { test, before, after } from 'node:test';
import assert from 'node:assert';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { newKeypair, signTx, b58enc } from '../lib/solana.mjs';
import * as kem from '../lib/pq/mlkem.mjs';

const PA = 19000 + Math.floor(Math.random() * 500), PB = PA + 1, A = `http://127.0.0.1:${PA}`, B = `http://127.0.0.1:${PB}`;
const procs = [];
async function startServer(env, port) {
  let logs = '';
  const p = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, PORT: String(port), ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  p.stdout.on('data', (d) => (logs += d)); p.stderr.on('data', (d) => (logs += d)); procs.push(p);
  for (let i = 0; i < 300 && !/Open http/.test(logs); i++) await new Promise((r) => setTimeout(r, 100));
  for (let i = 0; i < 100 && !/gift cards ready|startup check failed/.test(logs); i++) await new Promise((r) => setTimeout(r, 100));
  return () => logs;
}
let logsB, treasury;
before(async () => {
  await startServer({ QIFT_MODE: 'demo', DATA_DIR: 'data/tm-a-' + PA }, PA);
  const cfgA = await (await fetch(A + '/api/config')).json();
  treasury = newKeypair();
  // the treasury needs SOL on the chain to pay refund fees
  await fetch(A + '/sim/rpc', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'requestAirdrop', params: [treasury.address, 1e9] }) });
  const usdc = cfgA.tokens.find((t) => t.symbol === 'USDC').mint;
  fs.rmSync('data/tm-b-' + PB, { recursive: true, force: true });
  logsB = await startServer({
    QIFT_MODE: 'test', DATA_DIR: 'data/tm-b-' + PB, SOLANA_RPC_URL: A + '/sim/rpc', PRICE_BASE: A + '/sim/jup', JUPITER_BASE: A + '/sim/jup',
    RELOADLY_AUTH_URL: A + '/sim/reloadly/oauth/token', RELOADLY_API_URL: A + '/sim/reloadly', RELOADLY_CLIENT_ID: 'id', RELOADLY_CLIENT_SECRET: 'secret',
    TREASURY_ADDRESS: treasury.address, TREASURY_SECRET: b58enc(new Uint8Array([...treasury.seed, ...treasury.publicKey])), USDC_MINT: usdc, JUPITER_API_KEY: 'k',
  }, PB);
  assert.match(logsB(), /gift cards ready: 14 brands/, logsB());
});
after(async () => { procs.forEach((p) => p.kill()); await new Promise((r) => setTimeout(r, 200)); for (const d of ['data/tm-a-' + PA, 'data/tm-b-' + PB]) fs.rmSync(d, { recursive: true, force: true }); });

function client(base) {
  let cookie = '';
  return async (method, path, body) => {
    const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', 'x-qift': '1', cookie }, body: body ? JSON.stringify(body) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    return { ...(await r.json()), http: r.status };
  };
}

test('test mode: SOL and USDC on "devnet", memecoins blocked, refunds work', async () => {
  const kp = newKeypair(), api = client(B);
  await client(A)('POST', '/api/demo/faucet', { wallet: kp.address });
  const cfg = await api('GET', '/api/config');
  assert.equal(cfg.mode, 'test'); assert.equal(cfg.cluster, 'devnet');
  assert.equal(cfg.tokens.find((t) => t.symbol === 'BONK').payable, false);
  assert.ok(cfg.explorer.includes('cluster=devnet'));
  const n = await api('POST', '/api/auth/nonce', { wallet: kp.address });
  assert.equal((await api('POST', '/api/auth/verify', { wallet: kp.address, nonce: n.nonce, signature: b58enc(kp.sign(new TextEncoder().encode(n.message))) })).http, 200);
  const seed = new Uint8Array(crypto.createHash('sha512').update(kp.sign(new TextEncoder().encode(`Qift vault key v1\nWallet: ${kp.address}`))).digest());
  await api('POST', '/api/vault', { ek: Buffer.from(kem.keygen(seed).publicKey).toString('base64') });
  const bonk = await api('POST', '/api/orders', { kind: 'card', brand: 'Steam', value: 10, token: 'BONK' });
  assert.equal(bonk.http, 400); assert.match(bonk.error, /mainnet only/);
  for (const [token, brand, value] of [['SOL', 'Xbox', 10], ['USDC', 'Starbucks', 25]]) {
    const o = await api('POST', '/api/orders', { kind: 'card', brand, value, token });
    assert.equal(o.http, 200, JSON.stringify(o));
    const signed = signTx(Buffer.from(o.transaction, 'base64'), kp);
    let s = await api('POST', `/api/orders/${o.id}/submit`, { signedTransaction: Buffer.from(signed).toString('base64') });
    for (let i = 0; i < 80 && !['sealed', 'failed', 'refunded'].includes(s.status); i++) { await new Promise((r) => setTimeout(r, 250)); s = await api('GET', `/api/orders/${o.id}`); }
    assert.equal(s.status, 'sealed', token + ' ' + JSON.stringify(s) + logsB());
    assert.ok(s.receipt.payload.paid.cluster === 'devnet');
  }
  await fetch(A + '/sim/reloadly/sim/fail-next', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"error":"OUT_OF_STOCK"}' });
  const o = await api('POST', '/api/orders', { kind: 'card', brand: 'Amazon', value: 10, token: 'SOL' });
  const signed = signTx(Buffer.from(o.transaction, 'base64'), kp);
  let s = await api('POST', `/api/orders/${o.id}/submit`, { signedTransaction: Buffer.from(signed).toString('base64') });
  for (let i = 0; i < 80 && s.status !== 'refunded'; i++) { await new Promise((r) => setTimeout(r, 250)); s = await api('GET', `/api/orders/${o.id}`); }
  assert.equal(s.status, 'refunded', JSON.stringify(s));
  assert.equal(s.refund.status, 'confirmed');
});
