// Qift storage: a small key-value store with expiry, used for orders, sessions, vaults and locks
// - fileStore: in memory, written to data/store.json (for running on your own computer)
// - upstashStore: Upstash Redis over its REST API (for Vercel, where nothing on disk survives)
// Both expose the same async methods, so the rest of Qift doesn't care which one runs
import fs from 'node:fs';
import path from 'node:path';

const now = () => Date.now();

export function fileStore(file, { persist = true } = {}) {
  let kv = {}, lists = {};
  if (persist && fs.existsSync(file)) {
    try { ({ kv = {}, lists = {} } = JSON.parse(fs.readFileSync(file, 'utf8'))); }
    catch { const bad = file + '.corrupt-' + now(); fs.copyFileSync(file, bad); console.error(`[store] ${file} was unreadable, kept a copy at ${bad} and started fresh`); }
  }
  if (persist) fs.mkdirSync(path.dirname(file), { recursive: true });
  let timer = null;
  const flush = () => {
    if (!persist) return;
    const tmp = file + '.tmp', fd = fs.openSync(tmp, 'w');
    fs.writeSync(fd, JSON.stringify({ kv, lists })); fs.fsyncSync(fd); fs.closeSync(fd); fs.renameSync(tmp, file);
  };
  const dirty = (urgent) => { if (!persist) return; if (urgent) { clearTimeout(timer); timer = null; flush(); } else if (!timer) timer = setTimeout(() => { timer = null; try { flush(); } catch (e) { console.error('[store] write failed', e.message); } }, 25); };
  const live = (k) => { const e = kv[k]; if (!e) return null; if (e.x && e.x < now()) { delete kv[k]; return null; } return e; };
  if (persist) process.on('exit', () => { if (timer) try { flush(); } catch {} });
  return {
    kind: 'file',
    async get(k) { const e = live(k); return e ? structuredClone(e.v) : null; },
    async mget(keys) { return keys.map((k) => { const e = live(k); return e ? structuredClone(e.v) : null; }); },
    async set(k, v, { ex, nx, urgent = true } = {}) {
      if (nx && live(k)) return false;
      kv[k] = { v: structuredClone(v), x: ex ? now() + ex * 1000 : 0 }; dirty(urgent); return true;
    },
    async del(k) { delete kv[k]; dirty(true); },
    async lpush(k, v) { (lists[k] ||= []).unshift(v); dirty(true); },
    async lrange(k, a, b) { const l = lists[k] || []; return l.slice(a, b < 0 ? l.length + b + 1 : b + 1); },
    async ping() { return true; },
  };
}

export function upstashStore(url, token, { timeoutMs = 10000 } = {}) {
  url = url.replace(/\/+$/, '');
  async function call(cmd) {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const r = await fetch(url, { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify(cmd), signal: ctl.signal });
      const j = await r.json().catch(() => ({ error: `Upstash answered ${r.status}` }));
      if (!r.ok || j.error) throw new Error('Database error: ' + (j.error || r.status));
      return j.result;
    } catch (e) {
      if (e.name === 'AbortError') throw new Error('Database timed out');
      throw e;
    } finally { clearTimeout(t); }
  }
  const dec = (s) => (s == null ? null : JSON.parse(s));
  return {
    kind: 'upstash',
    async get(k) { return dec(await call(['GET', k])); },
    async mget(keys) { if (!keys.length) return []; return (await call(['MGET', ...keys])).map(dec); },
    async set(k, v, { ex, nx } = {}) {
      const cmd = ['SET', k, JSON.stringify(v)]; if (ex) cmd.push('EX', String(Math.ceil(ex))); if (nx) cmd.push('NX');
      return (await call(cmd)) === 'OK';
    },
    async del(k) { await call(['DEL', k]); },
    async lpush(k, v) { await call(['LPUSH', k, String(v)]); },
    async lrange(k, a, b) { return call(['LRANGE', k, String(a), String(b)]); },
    async ping() { return (await call(['PING'])) === 'PONG'; },
  };
}

// keeps test and live data apart in one database: every key gets the mode in front
export function prefixed(store, prefix) {
  const k = (x) => prefix + x;
  return {
    kind: store.kind,
    get: (x) => store.get(k(x)), mget: (xs) => store.mget(xs.map(k)), set: (x, v, o) => store.set(k(x), v, o), del: (x) => store.del(k(x)),
    lpush: (x, v) => store.lpush(k(x), v), lrange: (x, a, b) => store.lrange(k(x), a, b), ping: () => store.ping(),
  };
}

// picks the store from the environment: Upstash when its keys are set (Vercel adds them when you connect it)
export function storeFromEnv(env, dataDir, { persist = true } = {}) {
  const url = env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL, token = env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN;
  const mode = (env.QIFT_MODE || 'demo').toLowerCase();
  if (url && token) return prefixed(upstashStore(url, token), `qift:${mode}:`);
  return fileStore(path.join(dataDir, 'store.json'), { persist });
}
