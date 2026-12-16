// Operator commands against a running Qift server (set ADMIN_URL=https://your-site.vercel.app to use the hosted one)
//   npm run admin -- stats
//   npm run admin -- orders [status]        e.g. refund_due, needs_review
//   npm run admin -- refund <orderId>               send it from the treasury (needs TREASURY_SECRET on the server)
//   npm run admin -- refunded <orderId> <signature> record a refund you sent yourself from Phantom
//   npm run admin -- buyback <usd> [--dry]
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv } from '../lib/config.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
loadEnv(path.join(ROOT, '.env'));
const base = process.env.ADMIN_URL || `http://127.0.0.1:${process.env.PORT || 8787}`, token = process.env.ADMIN_TOKEN;
const [cmd, arg, flag] = process.argv.slice(2);
if (!token) { console.error('Set ADMIN_TOKEN in .env (any long random text), restart the server, then run this again'); process.exit(1); }
const call = async (method, p, body) => {
  const r = await fetch(base + p, { method, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }).catch(() => null);
  if (!r) { console.error(`Can't reach the server at ${base}, is it running?`); process.exit(1); }
  const j = await r.json(); if (!r.ok) { console.error(j.error); process.exit(1); } return j;
};
if (cmd === 'stats') console.log(await call('GET', '/api/admin/stats'));
else if (cmd === 'orders') console.table((await call('GET', '/api/admin/orders' + (arg ? `?status=${arg}` : ''))).map((o) => ({ id: o.id, status: o.status, brand: o.brand, value: o.value, paid: `${o.payAmount} ${o.token}`, received: o.received || '', wallet: o.wallet, error: (o.error || '').slice(0, 60) })));
else if (cmd === 'refund' && arg) console.log(await call('POST', `/api/admin/orders/${arg}/refund`));
else if (cmd === 'refunded' && arg && flag) console.log(await call('POST', `/api/admin/orders/${arg}/refunded`, { signature: flag }));
else if (cmd === 'buyback' && arg) console.log(await call('POST', '/api/admin/buyback', { usd: Number(arg), dry: flag === '--dry' }));
else console.log('Commands: stats | orders [status] | refund <orderId> | refunded <orderId> <signature> | buyback <usd> [--dry]');
