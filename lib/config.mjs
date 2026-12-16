// Reads .env and works out every setting from QIFT_MODE
import fs from 'node:fs';
import path from 'node:path';
import { USDC } from './catalog.mjs';
import { isAddress, keypairFromSecret } from './solana.mjs';

export function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    let v = m[2]; if (/^(['"]).*\1$/.test(v)) v = v.slice(1, -1);
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
}

export function getConfig(env = process.env, root = process.cwd()) {
  const mode = (env.QIFT_MODE || 'demo').toLowerCase();
  if (!['demo', 'test', 'live'].includes(mode)) throw new Error(`QIFT_MODE must be demo, test or live, it is "${mode}"`);
  const port = Number(env.PORT || 8787);
  const self = `http://127.0.0.1:${port}`;
  const dataDir = path.resolve(root, env.DATA_DIR || 'data');
  const c = {
    mode, port, dataDir, root,
    publicUrl: env.PUBLIC_URL || (env.VERCEL_PROJECT_PRODUCTION_URL ? 'https://' + env.VERCEL_PROJECT_PRODUCTION_URL : `http://localhost:${port}`),
    // on Vercel each request runs on its own, so order steps run inside the request instead of in the background
    serverless: !!env.VERCEL || env.QIFT_SERVERLESS === '1',
    signingSeed: env.QIFT_SIGNING_SEED || '',
    sourceUrl: env.SOURCE_URL || '',
    catalogOverrides: (() => { try { return env.RELOADLY_PRODUCTS ? JSON.parse(env.RELOADLY_PRODUCTS) : null; } catch { return null; } })(),
    cluster: mode === 'live' ? 'mainnet' : mode === 'test' ? 'devnet' : 'local',
    chainId: mode === 'live' ? 'solana:mainnet' : 'solana:devnet',
    rpcUrl: env.SOLANA_RPC_URL || (mode === 'live' ? 'https://api.mainnet-beta.solana.com' : mode === 'test' ? 'https://api.devnet.solana.com' : `${self}/sim/rpc`),
    jupiterBase: env.JUPITER_BASE || (mode === 'demo' ? `${self}/sim/jup` : 'https://api.jup.ag'),
    jupiterKey: env.JUPITER_API_KEY || '',
    priceBase: env.PRICE_BASE || (mode === 'demo' ? `${self}/sim/jup` : 'https://api.jup.ag'),
    usdcMint: env.USDC_MINT || (mode === 'live' ? USDC.mainnet : mode === 'test' ? USDC.devnet : null),
    qiftMint: env.QIFT_MINT || '',
    treasury: env.TREASURY_ADDRESS || '',
    treasurySecret: env.TREASURY_SECRET || '',
    payerSecret: env.PAYER_SECRET || '',
    payOverheadUsd: env.PAY_OVERHEAD_USD ? Number(env.PAY_OVERHEAD_USD) : 0.45,
    // SOL is paid straight to the treasury in demo and test (Jupiter has no devnet), and swapped to USDC on mainnet
    solDirect: env.SOL_DIRECT ? env.SOL_DIRECT === '1' : mode !== 'live',
    swapsEnabled: mode !== 'test',
    reloadly: {
      clientId: env.RELOADLY_CLIENT_ID || (mode === 'demo' ? 'demo' : ''),
      clientSecret: env.RELOADLY_CLIENT_SECRET || (mode === 'demo' ? 'demo' : ''),
      env: env.RELOADLY_ENV || (mode === 'live' ? 'live' : 'sandbox'),
      country: env.RELOADLY_COUNTRY || 'US',
    },
    cryptorefills: {
      apiUrl: env.CRYPTOREFILLS_API_URL || 'https://api.cryptorefills.com',
      partnerId: env.CRYPTOREFILLS_PARTNER_ID || '',
      email: env.CRYPTOREFILLS_EMAIL || '',
      country: env.CRYPTOREFILLS_COUNTRY || 'US',
    },
    orderTtlMs: 5 * 60e3,
    explorer: mode === 'live' ? 'https://solscan.io/tx/' : mode === 'test' ? 'https://solscan.io/tx/{sig}?cluster=devnet' : '',
  };
  // where the gift cards come from: Cryptorefills (live), a stand-in that issues test codes (test), or Reloadly
  c.supplier = (env.SUPPLIER || (mode === 'demo' || env.RELOADLY_CLIENT_ID ? 'reloadly' : mode === 'live' ? 'cryptorefills' : 'test')).toLowerCase();
  // refunds go out on their own when the server holds the treasury key (always with Cryptorefills), or by hand
  c.autoRefund = env.AUTO_REFUND ? env.AUTO_REFUND === '1' : mode !== 'live' || c.supplier === 'cryptorefills';
  const sandbox = c.reloadly.env !== 'live';
  c.reloadly.audience = sandbox ? 'https://giftcards-sandbox.reloadly.com' : 'https://giftcards.reloadly.com';
  c.reloadly.authUrl = env.RELOADLY_AUTH_URL || (mode === 'demo' ? `${self}/sim/reloadly/oauth/token` : 'https://auth.reloadly.com/oauth/token');
  c.reloadly.apiUrl = env.RELOADLY_API_URL || (mode === 'demo' ? `${self}/sim/reloadly` : c.reloadly.audience);
  return c;
}

export function checkConfig(c) {
  const errs = [];
  if (c.mode !== 'demo') {
    if (!isAddress(c.treasury)) errs.push('TREASURY_ADDRESS must be your treasury wallet\'s public address (base58)');
    if (!['reloadly', 'cryptorefills', 'test'].includes(c.supplier)) errs.push('SUPPLIER must be cryptorefills, test or reloadly');
    if (c.supplier === 'reloadly' && (!c.reloadly.clientId || !c.reloadly.clientSecret)) errs.push('RELOADLY_CLIENT_ID and RELOADLY_CLIENT_SECRET are needed, copy them from the Reloadly dashboard (Developers > API settings)');
    if (c.supplier === 'cryptorefills') {
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(c.cryptorefills.email)) errs.push('CRYPTOREFILLS_EMAIL must be the email address Cryptorefills sends order copies to');
      if (!c.treasurySecret && !c.payerSecret) errs.push('Cryptorefills is paid per card from your card wallet: set TREASURY_SECRET (or PAYER_SECRET for a separate card wallet)');
      if (c.mode !== 'live') errs.push('Cryptorefills sells real cards on mainnet only. In test mode leave SUPPLIER empty to use test codes');
    }
    if (c.supplier === 'test' && c.mode === 'live') errs.push('SUPPLIER=test gives worthless codes, it can\'t run in live mode');
    if (c.payerSecret) { try { keypairFromSecret(c.payerSecret); } catch (e) { errs.push('PAYER_SECRET could not be read: ' + e.message); } }
    if (c.qiftMint && !isAddress(c.qiftMint)) errs.push('QIFT_MINT must be a token mint address, or leave it empty before launch');
    if (c.treasurySecret) { try { if (keypairFromSecret(c.treasurySecret).address !== c.treasury) errs.push('TREASURY_SECRET belongs to a different wallet than TREASURY_ADDRESS'); } catch (e) { errs.push('TREASURY_SECRET could not be read: ' + e.message); } }
    if (c.mode === 'live' && c.supplier === 'reloadly' && c.reloadly.env !== 'live') errs.push('Live mode needs RELOADLY_ENV=live, sandbox codes have no value');
    if (c.signingSeed && !/^[0-9a-f]{64}$/i.test(c.signingSeed)) errs.push('QIFT_SIGNING_SEED must be 64 hex characters, or leave it empty');
    if (c.sourceUrl && !/^https:\/\//.test(c.sourceUrl)) errs.push('SOURCE_URL must start with https://');
  }
  return errs;
}
