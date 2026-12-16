// Vercel entry point: every /api/... request comes here (see vercel.json). The website itself is served from public/
import { getConfig, checkConfig } from '../lib/config.mjs';
import { storeFromEnv } from '../lib/store.mjs';
import { createApp, send } from '../lib/app.mjs';

const log = (...a) => console.log(...a);
let app = null, problems = [];
function boot() {
  if (app || problems.length) return;
  const cfg = getConfig(process.env, process.cwd());
  cfg.dataDir = '/tmp/qift';
  problems = checkConfig(cfg);
  if (cfg.mode === 'demo') problems.push('Demo mode runs a pretend chain in memory and can\'t run on Vercel. Set QIFT_MODE to test (devnet, free) or live');
  const store = storeFromEnv(process.env, cfg.dataDir, { persist: false });
  if (store.kind !== 'upstash') problems.push('No database connected. In Vercel open Storage, add Upstash for Redis and connect it to this project, then redeploy');
  if (!problems.length) app = createApp({ cfg, store, log });
}

// Vercel normally keeps the address that was asked for in req.url. If it hands over the rewritten one
// (/api/index?__p=orders/abc), put the original path back
function originalUrl(req) {
  const u = new URL(req.url, 'http://x');
  const orig = u.searchParams.get('__p');
  u.searchParams.delete('__p');
  if (u.pathname === '/api/index' || u.pathname === '/api') { if (orig != null) u.pathname = '/api/' + orig; }
  req.url = u.pathname + (u.search || '');
}

export default async function handler(req, res) {
  originalUrl(req);
  try { boot(); } catch (e) { problems = [e.message]; }
  if (!app) {
    const p = new URL(req.url, 'http://x').pathname;
    return send(res, p === '/api/health' ? 200 : 503, { ok: false, error: 'Qift isn\'t set up yet: ' + problems.join(' · '), problems, code: 'setup' });
  }
  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket?.remoteAddress || 'x';
  return app.handle(req, res, ip);
}
