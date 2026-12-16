// Qift server for your own computer: API, static site and (in demo mode) the local chain, Jupiter and Reloadly stand-ins
// On Vercel, api/index.mjs serves the same API and Vercel serves public/
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { loadEnv, getConfig, checkConfig } from './lib/config.mjs';
import { storeFromEnv } from './lib/store.mjs';
import { createApp, send, readBody } from './lib/app.mjs';
import { b58enc, newKeypair } from './lib/solana.mjs';
import { WSOL } from './lib/catalog.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
loadEnv(path.join(ROOT, '.env'));
const cfg = getConfig(process.env, ROOT);
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const problems = checkConfig(cfg);
if (problems.length) { console.error('\nQift can\'t start, fix these in your .env file:\n' + problems.map((p) => '  - ' + p).join('\n') + '\n'); process.exit(1); }

let sim = null, demoTokens = null;
if (cfg.mode === 'demo') {
  const { createChain } = await import('./lib/sim/chain.mjs');
  const { createJupiter } = await import('./lib/sim/jupiter.mjs');
  const { createReloadly } = await import('./lib/sim/reloadly.mjs');
  const { createCryptorefills } = await import('./lib/sim/cryptorefills.mjs');
  const chain = createChain();
  const P = { SOL: 59.15, USDC: 1, PENGU: 0.00343169, TRUMP: 0.754851, BONK: 0.00000195, WIF: 0.125264, FARTCOIN: 0.061192, PIPPIN: 0.01024113, POPCAT: 0.02392991, MEW: 0.0002566, GOAT: 0.01032883, MOODENG: 0.02618894, PNUT: 0.02432008, CHILLGUY: 0.00004113, QIFT: 0.00004 };
  demoTokens = Object.entries(P).map(([symbol, usdPrice]) => {
    const decimals = symbol === 'SOL' ? 9 : symbol === 'BONK' ? 5 : 6;
    return { symbol, usdPrice, decimals, mint: symbol === 'SOL' ? WSOL : chain.createMint(decimals), kind: symbol === 'SOL' ? 'sol' : symbol === 'USDC' ? 'usdc' : 'spl' };
  });
  const treasury = newKeypair();
  chain.airdrop(treasury.address, 2e9);
  cfg.treasury = treasury.address;
  cfg.treasurySecret = b58enc(new Uint8Array([...treasury.seed, ...treasury.publicKey]));
  cfg.usdcMint = demoTokens.find((t) => t.symbol === 'USDC').mint;
  cfg.qiftMint = demoTokens.find((t) => t.symbol === 'QIFT').mint;
  sim = { chain, jup: createJupiter(chain, demoTokens), rel: createReloadly(), crx: createCryptorefills(chain, cfg.usdcMint), faucet: new Map() };
  // demo state lives in memory, so the order database starts fresh too
  cfg.dataDir = path.join(cfg.dataDir, 'demo');
}
fs.mkdirSync(cfg.dataDir, { recursive: true });
// demo mode keeps everything in memory, so it starts fresh every run
const store = storeFromEnv(cfg.mode === 'demo' ? {} : process.env, cfg.dataDir, { persist: cfg.mode !== 'demo' });
const { q, handle, ready, adminToken } = createApp({ cfg, store, log, demoTokens, sim });

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.webp': 'image/webp' };
function serveStatic(req, res, urlPath) {
  let file;
  if (urlPath.startsWith('/pq/')) file = path.join(ROOT, 'lib/pq', path.basename(urlPath));
  else { const p = urlPath === '/' ? '/index.html' : urlPath; file = path.join(ROOT, 'public', path.normalize(p).replace(/^(\.\.[/\\])+/, '')); }
  if (!file.startsWith(path.join(ROOT, 'public')) && !file.startsWith(path.join(ROOT, 'lib/pq'))) return send(res, 404, { error: 'Not found' });
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, { error: 'Not found' });
    const ext = path.extname(file);
    if (ext === '.html' || ext === '.js' || ext === '.mjs') return send(res, 200, data, { 'content-type': MIME[ext], 'cache-control': 'no-cache' });
    send(res, 200, data, { 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': 'public, max-age=3600' });
  });
}

async function handleSim(req, res, p, url) {
  const body = req.method === 'POST' ? await readBody(req) : null;
  if (p === '/sim/rpc') return send(res, 200, await sim.chain.http(body));
  const query = Object.fromEntries(url.searchParams);
  let r;
  if (p.startsWith('/sim/jup')) r = sim.jup.route(req.method, p.slice(8), query, body);
  else if (p.startsWith('/sim/reloadly')) r = sim.rel.route(req.method, p.slice(13), query, body, req.headers);
  else if (p.startsWith('/sim/crx')) r = sim.crx.route(req.method, p.slice(8), query, body);
  else r = [404, { error: 'not found' }];
  send(res, r[0], r[1]);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x'), p = url.pathname;
  try {
    if (sim && p.startsWith('/sim/')) {
      const ip = req.socket.remoteAddress || '';
      if (!/^(::1|127\.|::ffff:127\.)/.test(ip)) return send(res, 403, { error: 'local only' });
      return await handleSim(req, res, p, url);
    }
    if (!p.startsWith('/api/')) return serveStatic(req, res, p);
    return await handle(req, res, req.socket.remoteAddress || 'x');
  } catch (e) { log('[server] ' + (e.stack || e.message)); try { send(res, 500, { error: 'Server error' }); } catch {} }
});

server.listen(cfg.port, '0.0.0.0', async () => {
  log(`Qift ${cfg.mode} mode on ${cfg.publicUrl} (storage: ${store.kind === 'upstash' ? 'Upstash Redis' : cfg.mode === 'demo' ? 'memory' : path.join(cfg.dataDir, 'store.json')})`);
  if (cfg.mode !== 'demo' && !cfg.jupiterKey) log('looking up token mints on Jupiter, about 25 seconds the first time (add JUPITER_API_KEY to make it instant)');
  await ready();
  if (q.tokens.length) log(`tokens ready: ${q.tokens.map((t) => t.symbol).join(', ')}`);
  if (Object.keys(q.catalog).length) log(`gift cards ready: ${Object.keys(q.catalog).length} brands from ${cfg.mode === 'demo' ? 'the demo supplier' : q.supplier.name}`);
  else log('startup check failed: no gift cards loaded from the supplier\nThe site still runs, fix the setting above and restart');
  if (cfg.mode !== 'demo') { const b = await q.supplier.balance().catch((e) => ({ error: e.message })); log(b.error ? `supplier balance check failed: ${b.error}` : `supplier balance: ${b.balance} ${b.currencyCode}`); }
  await q.resume().catch((e) => log('resume failed: ' + e.message));
  console.log(`\n  Open ${cfg.publicUrl} in your browser\n`);
  if (adminToken && cfg.mode === 'demo') console.log(`  Admin token for this demo run: ${adminToken}\n`);
});
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { log('shutting down'); server.close(); process.exit(0); });
export { server, q, cfg };
