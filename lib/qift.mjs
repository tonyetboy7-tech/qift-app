// Qift core: tokens, prices, sign-in, orders, payment checks, fulfilment, sealing, receipts and refunds
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { BRANDS, VALUES, BOX_PRICE, BOX_ODDS, BOX_BRANDS, FEE_TIERS, feeFor, MEMECOINS, WSOL, KNOWN_MINTS } from './catalog.mjs';
import { b58enc, b58dec, isAddress, pk, edVerify, buildTx, ix, parseTx, verifySignatures, signers, ata, PROGRAMS, keypairFromSecret, signTx, isZero, txSignature } from './solana.mjs';
import { rpcClient } from './rpc.mjs';
import { jupiterClient } from './jupiter.mjs';
import { reloadlyClient, SupplierError } from './supplier.mjs';
import { cryptorefillsClient, testSupplier, SupplierError as CrError, CR_DONE, CR_FAILED, CR_REVIEW } from './cryptorefills.mjs';
import { serverKeyFromSeed, newSeed, legacySeed, sealTo, checkVaultKey, vaultFingerprint, sha256, canon } from './seal.mjs';

export class UserError extends Error { constructor(msg, status = 400, code = 'bad_request') { super(msg); this.status = status; this.code = code; } }
const now = () => Date.now();
const rid = (n = 16) => { const a = 'abcdefghjkmnpqrstuvwxyz23456789', b = crypto.randomBytes(n); return [...b].map((x) => a[x % a.length]).join(''); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fmtUnits = (amount, decimals) => { const s = BigInt(amount).toString().padStart(decimals + 1, '0'); const w = s.slice(0, -decimals) || '0', f = decimals ? s.slice(-decimals).replace(/0+$/, '') : ''; return f ? `${w}.${f}` : w; };
export const FINAL = new Set(['sealed', 'failed', 'expired', 'refunded']);

// S is the store (lib/store.mjs). Keys: o:<id> order, ow:<wallet> and oall order lists, s:<hash> session,
// n:<nonce> sign-in request, v:<wallet> vault key, sig:<signature> payment already used, lock:<id>, meta, cache:*
export function createQift(cfg, S, { log = console.log } = {}) {
  const rpc = rpcClient(cfg.rpcUrl), jup = jupiterClient(cfg.jupiterBase, cfg.jupiterKey), prc = jupiterClient(cfg.priceBase, cfg.jupiterKey);
  const treasuryKp = cfg.treasurySecret ? keypairFromSecret(cfg.treasurySecret) : null;
  // the wallet that pays Cryptorefills for each card: PAYER_SECRET, or the treasury itself
  const payerKp = cfg.payerSecret ? keypairFromSecret(cfg.payerSecret) : treasuryKp;
  const supplier = cfg.supplier === 'cryptorefills' ? cryptorefillsClient({ ...cfg.cryptorefills, log })
    : cfg.supplier === 'test' ? testSupplier()
    : Object.assign(reloadlyClient({ ...cfg.reloadly, overrides: cfg.catalogOverrides || readJson(path.join(cfg.dataDir, 'catalog.json'), {}) }), { kind: 'reloadly', name: 'Reloadly' });
  if (supplier.kind !== 'reloadly') supplier.balance = async () => {
    if (supplier.pays === false) return { balance: 'unlimited', currencyCode: 'test codes' };
    if (!payerKp) return { error: 'no card wallet key set (TREASURY_SECRET or PAYER_SECRET)' };
    const accs = await rpc.tokenAccounts(payerKp.address, cfg.usdcMint);
    return { balance: Number(accs.reduce((s, a) => s + a.amount, 0n)) / 1e6, currencyCode: 'USDC in the card wallet ' + payerKp.address };
  };
  // paying Cryptorefills opens a USDC account at each order's fresh payment address (about 0.002 SOL),
  // so that cost is added to the supplier price
  const overhead = supplier.kind === 'cryptorefills' ? cfg.payOverheadUsd : 0;
  const costOf = (b, v) => (catalog[b]?.cost?.[v] ?? v) + overhead;
  const running = new Map();
  let tokens = [], catalog = {}, priceCache = { at: 0, map: {} }, signer = null;

  function readJson(f, d) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } }
  const getO = (id) => S.get('o:' + id);
  const putO = (o) => S.set('o:' + o.id, o);

  // the receipt signing key: from QIFT_SIGNING_SEED, or made once and kept in the store
  async function initSigner() {
    if (signer) return signer;
    let seed = cfg.signingSeed || await S.get('serverkey');
    if (!seed) {
      const legacy = legacySeed(path.join(cfg.dataDir, 'server-key.json'));
      await S.set('serverkey', legacy || newSeed(), { nx: true });
      seed = await S.get('serverkey');
    }
    signer = serverKeyFromSeed(seed);
    return signer;
  }

  // ---------- tokens
  async function initTokens(demoTokens) {
    if (demoTokens) { tokens = demoTokens; return tokens; }
    const list = [{ symbol: 'SOL', mint: WSOL, decimals: 9, kind: 'sol' }, { symbol: 'USDC', mint: cfg.usdcMint, decimals: 6, kind: 'usdc' }];
    const cache = (await S.get('cache:tokens')) || {};
    for (const sym of MEMECOINS) {
      let t = cache[sym] && now() - cache[sym].at < 86400e3 ? cache[sym] : null;
      if (!t) {
        try {
          const res = await prc.search(sym);
          const hit = res.filter((x) => (x.symbol || '').toUpperCase() === sym && x.isVerified !== false).sort((a, b) => (b.liquidity || 0) - (a.liquidity || 0))[0];
          if (hit) t = { mint: hit.id, decimals: hit.decimals, at: now() };
        } catch (e) { log(`[tokens] could not look up ${sym} on Jupiter: ${e.message}`); }
        if (!t && cache[sym]) t = cache[sym];
        if (!t && KNOWN_MINTS[sym]) t = { mint: KNOWN_MINTS[sym], decimals: sym === 'BONK' ? 5 : 6, at: 0 };
        if (t) cache[sym] = t;
        await sleep(cfg.jupiterKey ? 50 : 2100); // keyless Jupiter allows 0.5 requests a second
      }
      if (t) list.push({ symbol: sym, mint: t.mint, decimals: t.decimals, kind: 'spl' });
    }
    await S.set('cache:tokens', cache, { urgent: false }).catch(() => {});
    if (cfg.qiftMint) list.push({ symbol: 'QIFT', mint: cfg.qiftMint, decimals: 6, kind: 'spl' });
    tokens = list; return tokens;
  }
  const payable = (t) => t.kind === 'usdc' || (t.kind === 'sol' && cfg.solDirect) || cfg.swapsEnabled;
  const tokenBy = (sym) => tokens.find((t) => t.symbol === sym);

  // any token Jupiter knows, found by its mint address
  async function resolveToken(x) {
    x = String(x || '').trim();
    const known = tokens.find((t) => t.symbol === x || t.mint === x);
    if (known) return known;
    if (!isAddress(x)) return null;
    let t = await S.get('tok:' + x).catch(() => null);
    if (!t) {
      let hit = null;
      try { hit = (await prc.search(x)).find((r) => r.id === x); } catch (e) { log('[tokens] lookup failed: ' + e.message); throw new UserError('Couldn\'t look that token up on Jupiter right now, try again in a minute', 503, 'route'); }
      if (!hit) throw new UserError('Jupiter doesn\'t list a token at that address, check you copied the mint address', 404, 'no_token');
      t = { symbol: String(hit.symbol || 'TOKEN').slice(0, 16), name: String(hit.name || '').slice(0, 40), mint: x, decimals: hit.decimals, kind: 'spl', custom: true, verified: hit.isVerified === true, liquidity: hit.liquidity || null };
      if (!Number.isInteger(t.decimals)) throw new UserError('Jupiter returned no decimals for that token', 502, 'route');
      await S.set('tok:' + x, t, { ex: 86400 }).catch(() => {});
    }
    return t;
  }
  async function priceOf(t) {
    if (!t.custom) return (await prices())[t.symbol];
    const r = await prc.prices([t.mint]).catch(() => ({}));
    return r[t.mint]?.usdPrice || null;
  }
  async function tokenInfo(mint) {
    const t = await resolveToken(mint);
    if (!t) throw new UserError('That is not a Solana token address');
    return { symbol: t.symbol, name: t.name || t.symbol, mint: t.mint, decimals: t.decimals, custom: !!t.custom, verified: t.custom ? t.verified : true, liquidity: t.liquidity || null, usdPrice: await priceOf(t), payable: payable(t), note: payable(t) ? '' : 'Mainnet only' };
  }

  async function prices() {
    if (now() - priceCache.at < 30e3) return priceCache.map;
    const ids = tokens.map((t) => (cfg.mode === 'test' && t.kind === 'usdc' ? null : t.mint)).filter(Boolean);
    const map = {};
    try {
      const r = await prc.prices(ids);
      for (const t of tokens) { const p = r[t.mint]?.usdPrice; if (p) map[t.symbol] = p; }
    } catch (e) { log('[prices] ' + e.message); if (priceCache.at) return priceCache.map; }
    if (!map.USDC) map.USDC = 1;
    priceCache = { at: now(), map }; return map;
  }

  // ---------- catalog
  async function loadCatalog({ fresh = true } = {}) {
    if (!fresh) { const c = await S.get('cache:catalog').catch(() => null); if (c && Object.keys(c).length) { catalog = c; return catalog; } }
    try { catalog = await supplier.loadCatalog(true); await S.set('cache:catalog', catalog, { ex: 3600, urgent: false }).catch(() => {}); }
    catch (e) { log('[supplier] catalog failed: ' + e.message); if (!Object.keys(catalog).length) throw e; }
    return catalog;
  }
  const boxBrands = () => BOX_BRANDS.filter((b) => catalog[b] && BOX_ODDS.every(([v]) => catalog[b].values.includes(v)));

  function publicConfig() {
    return {
      mode: cfg.mode, cluster: cfg.cluster, chain: cfg.chainId, treasury: cfg.treasury, qiftMint: cfg.qiftMint || null, explorer: cfg.explorer,
      tokens: tokens.map((t) => ({ symbol: t.symbol, mint: t.mint, decimals: t.decimals, payable: payable(t), note: payable(t) ? '' : 'Mainnet only' })),
      brands: BRANDS.map((b) => ({ name: b, values: catalog[b]?.values || [], cost: catalog[b]?.cost ? Object.fromEntries(Object.entries(catalog[b].cost).map(([v, c]) => [v, Math.round((c + overhead) * 100) / 100])) : null, redeem: catalog[b]?.redeem || '' })), supplierName: supplier.name,
      values: VALUES, box: { price: BOX_PRICE, odds: BOX_ODDS, brands: boxBrands() }, feeTiers: FEE_TIERS,
      receiptKey: signer?.fingerprint || null, supplierOk: Object.keys(catalog).length > 0, source: cfg.sourceUrl || null,
    };
  }

  // ---------- sign in with the wallet
  const loginMessage = (w, nonce, at) => `Qift wants you to sign in\n\nWallet: ${w}\nNonce: ${nonce}\nIssued: ${at}\n\nThis only proves you own this wallet, it can't move any funds`;
  async function nonce(wallet) {
    if (!isAddress(wallet)) throw new UserError('That is not a Solana wallet address');
    const n = rid(20), at = new Date().toISOString();
    await S.set('n:' + n, { wallet, at }, { ex: 300 });
    return { nonce: n, message: loginMessage(wallet, n, at) };
  }
  async function login(wallet, n, sigB58) {
    const rec = await S.get('n:' + String(n || '').slice(0, 64));
    if (!rec || rec.wallet !== wallet) throw new UserError('This sign-in request expired, press Connect wallet again', 401, 'nonce');
    let sig; try { sig = b58dec(sigB58); } catch { throw new UserError('The wallet signature is not valid base58', 401); }
    if (sig.length !== 64 || !edVerify(pk(wallet), new TextEncoder().encode(loginMessage(wallet, n, rec.at)), sig)) throw new UserError('The wallet signature did not match this wallet', 401, 'bad_signature');
    // each sign-in request works once
    if (!(await S.set('nu:' + n, 1, { nx: true, ex: 600 }))) throw new UserError('This sign-in request was already used, press Connect wallet again', 401, 'nonce');
    await S.del('n:' + n);
    const token = crypto.randomBytes(32).toString('base64url');
    await S.set('s:' + sha256(token), { wallet }, { ex: 7 * 86400 });
    return token;
  }
  const session = async (token) => { if (!token || token.length > 100) return null; const s = await S.get('s:' + sha256(token)); return s?.wallet || null; };
  const logout = async (token) => { if (token) await S.del('s:' + sha256(token)); };
  const vault = (w) => S.get('v:' + w);

  async function setVault(wallet, ekB64) {
    const ek = checkVaultKey(ekB64);
    const v = { ek: Buffer.from(ek).toString('base64'), fp: vaultFingerprint(ek), at: now() };
    await S.set('v:' + wallet, v); return v.fp;
  }

  // ---------- balances and tiers
  async function balances(wallet) {
    const out = { SOL: { amount: '0', ui: 0 } };
    const lam = await rpc.balance(wallet); out.SOL = { amount: String(lam), ui: lam / 1e9 };
    const progs = cfg.mode === 'demo' ? [PROGRAMS.token] : [PROGRAMS.token, PROGRAMS.token2022];
    const accs = (await Promise.all(progs.map((p) => rpc.tokenAccountsAll(wallet, p).catch(() => [])))).flat();
    for (const t of tokens) {
      if (t.kind === 'sol') continue;
      const amt = accs.filter((a) => a.mint === t.mint).reduce((s, a) => s + a.amount, 0n);
      out[t.symbol] = { amount: amt.toString(), ui: Number(amt) / 10 ** t.decimals };
    }
    // every token the wallet holds, by mint, so a pasted token shows its balance too
    out.mints = {};
    for (const a of accs) if (a.decimals != null) out.mints[a.mint] = (out.mints[a.mint] || 0) + Number(a.amount) / 10 ** a.decimals;
    return out;
  }
  async function tier(wallet) {
    if (!cfg.qiftMint) return { qift: 0, fee: FEE_TIERS.at(-1)[1] };
    const q = (await rpc.tokenAccountsAll(wallet, PROGRAMS.token).catch(() => [])).concat(cfg.mode === 'demo' ? [] : await rpc.tokenAccountsAll(wallet, PROGRAMS.token2022).catch(() => []))
      .filter((a) => a.mint === cfg.qiftMint).reduce((s, a) => s + Number(a.amount) / 10 ** a.decimals, 0);
    return { qift: q, fee: feeFor(q) };
  }

  // ---------- orders
  function view(o, full = false) {
    const v = {
      id: o.id, kind: o.kind, brand: o.brand, value: o.value, token: o.token, payAmount: o.payDisplay, payUsd: o.payUsd, fee: o.feeRate, status: o.status,
      createdAt: o.createdAt, expiresAt: o.expiresAt, signature: o.signature || null, error: o.error || null, openedAt: o.openedAt || null,
      refund: o.refund ? { status: o.refund.status, amount: o.refund.display, signature: o.refund.signature || null } : null,
      box: o.box ? { commit: o.box.commit, clientSeed: o.box.clientSeed, value: o.box.value ?? null, serverSeed: o.status === 'sealed' ? o.box.serverSeed : null, roll: o.box.roll ?? null } : null,
      receipt: o.receipt || null,
    };
    if (full && o.status === 'awaiting_signature') v.transaction = o.txB64;
    return v;
  }
  async function ordersOf(wallet, n = 100) {
    const ids = await S.lrange('ow:' + wallet, 0, n - 1);
    return (await S.mget(ids.map((i) => 'o:' + i))).filter(Boolean);
  }
  async function listOrders(wallet) {
    const os = await ordersOf(wallet);
    for (const o of os) if (o.status === 'awaiting_signature' && now() > o.expiresAt + 5000) { o.status = 'expired'; await putO(o); }
    return os.filter((o) => o.status !== 'expired').sort((a, b) => b.createdAt - a.createdAt).map((o) => view(o));
  }
  async function getOrder(wallet, id) { const o = await getO(String(id).slice(0, 40)); if (!o || o.wallet !== wallet) throw new UserError('Order not found', 404, 'not_found'); return o; }

  async function createOrder(wallet, { kind, brand, value, token, clientSeed }) {
    if (!['card', 'box'].includes(kind)) throw new UserError('Pick a gift card or a box');
    if (!(await vault(wallet))) throw new UserError('Set up your vault key first, so your code can be sealed to you', 409, 'no_vault');
    const recent = (await ordersOf(wallet, 10)).filter((o) => now() - o.createdAt < 60e3).length;
    if (recent >= 8) throw new UserError('Too many orders in a minute, wait a moment and try again', 429, 'rate');
    const t = await resolveToken(token);
    if (!t) throw new UserError(`${String(token).slice(0, 20)} isn't a token Qift knows, paste its mint address instead`);
    if (!payable(t)) throw new UserError(`${t.symbol} swaps run on mainnet only, pay with SOL or USDC on devnet`);
    if (!catalog[brand]) throw new UserError(`${brand} cards aren't available from the supplier right now`);
    let cardValue = null, base;
    if (kind === 'card') {
      value = Number(value);
      if (!catalog[brand].values.includes(value)) throw new UserError(`${brand} doesn't offer a $${value} card, pick ${catalog[brand].values.map((v) => '$' + v).join(', ')}`);
      cardValue = value; base = value;
    } else {
      if (!boxBrands().includes(brand)) throw new UserError(`There's no ${brand} box right now`);
      base = BOX_PRICE;
    }
    const { fee } = await tier(wallet);
    // the buyer pays what the supplier charges for the card, plus Qift's fee on the card value
    const cost = kind === 'card' ? costOf(brand, cardValue) : Math.max(BOX_PRICE, BOX_ODDS.reduce((s, [v, p]) => s + p * costOf(brand, v), 0));
    const payUsd = Math.round((cost + base * fee) * 100) / 100;
    const id = rid(16), o = { id, wallet, kind, brand, value: cardValue, token: t.symbol, mint: t.mint, feeRate: fee, feeUsd: Math.round(base * fee * 100) / 100, supplierUsd: Math.round(cost * 100) / 100, payUsd, createdAt: now(), status: 'awaiting_signature' };
    if (kind === 'box') {
      const serverSeed = crypto.randomBytes(32).toString('hex');
      const cs = /^[0-9a-f]{16,64}$/i.test(clientSeed || '') ? clientSeed.toLowerCase() : crypto.randomBytes(16).toString('hex');
      o.box = { serverSeed, commit: sha256(serverSeed), clientSeed: cs, odds: BOX_ODDS };
    }
    const usdcMint = cfg.usdcMint;
    if (t.kind === 'usdc' || (t.kind === 'sol' && cfg.solDirect)) {
      const { blockhash, lastValidBlockHeight } = await rpc.blockhash();
      const ins = [ix.computeLimit(80000), ix.computePrice(cfg.mode === 'live' ? 20000 : 0)];
      if (t.kind === 'usdc') {
        const need = BigInt(Math.ceil(payUsd * 1e6));
        const mine = await rpc.tokenAccounts(wallet, usdcMint);
        const src = mine.filter((a) => a.amount >= need).sort((a, b) => (b.amount > a.amount ? 1 : -1))[0];
        if (!src) { const have = mine.reduce((s, a) => s + a.amount, 0n); throw new UserError(`Not enough USDC, this needs ${fmtUnits(need, 6)} and your wallet has ${fmtUnits(have, 6)}`, 400, 'funds'); }
        const theirs = await rpc.tokenAccounts(cfg.treasury, usdcMint);
        let dest = theirs[0]?.pubkey;
        if (!dest) { dest = ata(cfg.treasury, usdcMint); ins.push(ix.createAtaIdempotent(wallet, dest, cfg.treasury, usdcMint)); }
        ins.push(ix.transferChecked(src.pubkey, usdcMint, dest, wallet, need, 6, src.program));
        Object.assign(o, { method: 'usdc', expect: need.toString(), payDisplay: fmtUnits(need, 6) });
      } else {
        const p = (await prices()).SOL; if (!p) throw new UserError('SOL price is unavailable right now, try again in a minute', 503, 'price');
        const lamports = BigInt(Math.ceil((payUsd / p) * 1e9));
        const have = BigInt(await rpc.balance(wallet));
        if (have < lamports + 20000n) throw new UserError(`Not enough SOL, this needs ${fmtUnits(lamports, 9)} SOL plus a tiny network fee and your wallet has ${fmtUnits(have, 9)}`, 400, 'funds');
        ins.push(ix.transfer(wallet, cfg.treasury, lamports));
        Object.assign(o, { method: 'sol', expect: lamports.toString(), payDisplay: fmtUnits(lamports, 9), solPrice: p });
      }
      ins.push(ix.memo(`qift:${id}`, wallet));
      const { tx, message } = buildTx({ feePayer: wallet, recentBlockhash: blockhash, instructions: ins });
      Object.assign(o, { txB64: Buffer.from(tx).toString('base64'), msgHash: sha256(message), lastValidBlockHeight, expiresAt: now() + 75e3 });
    } else {
      // swap through Jupiter, the output (USDC) goes straight to the treasury
      const needBase = BigInt(Math.ceil(payUsd * 1e6)), target = needBase * 101n / 100n;
      const p = await priceOf(t);
      if (!p) throw new UserError(`No price for ${t.symbol} right now, pick another token`, 503, 'price');
      let amount = BigInt(Math.ceil(Number(target) / 1e6 / p * 1.01 * 10 ** t.decimals)), q = null;
      for (let i = 0; i < 4; i++) {
        q = await jup.order({ inputMint: t.mint, outputMint: usdcMint, amount: amount.toString(), taker: wallet, receiver: cfg.treasury });
        if (q.transaction === '' || q.errorCode) throw new UserError(q.errorCode === 1 ? `Not enough ${t.symbol} in your wallet for this card` : `Jupiter couldn't build this swap: ${q.errorMessage || 'no route'}`, 400, 'route');
        if (!q.transaction) throw new UserError('Jupiter returned a quote without a transaction', 502, 'route');
        if (BigInt(q.outAmount) >= target) break;
        amount = amount * target / BigInt(q.outAmount) * 1005n / 1000n + 1n;
      }
      if (BigInt(q.outAmount) < needBase) throw new UserError(`Couldn't get a stable ${t.symbol} price, try again`, 502, 'route');
      const raw = Buffer.from(q.transaction, 'base64');
      const parsed = parseTx(raw);
      if (!signers(parsed).includes(wallet)) throw new UserError('Jupiter built a transaction your wallet doesn\'t sign', 502, 'route');
      Object.assign(o, { method: 'jupiter', requestId: q.requestId, txB64: q.transaction, msgHash: sha256(parsed.message), expect: needBase.toString(), inAmount: q.inAmount, payDisplay: fmtUnits(q.inAmount, t.decimals), expiresAt: now() + 60e3 });
    }
    await putO(o); await S.lpush('ow:' + wallet, id); await S.lpush('oall', id);
    return view(o, true);
  }

  async function submit(wallet, id, signedB64) {
    const o = await getOrder(wallet, id);
    if (o.status !== 'awaiting_signature') throw new UserError('This order was already sent', 409, 'state');
    if (now() > o.expiresAt) { o.status = 'expired'; await putO(o); throw new UserError('This quote expired before it was signed, start the swap again for a fresh price', 410, 'expired'); }
    let raw, t;
    try { raw = Buffer.from(String(signedB64 || ''), 'base64'); t = parseTx(raw); } catch { throw new UserError('The signed transaction could not be read'); }
    // some wallets add a priority fee or safety checks before signing. That's fine for direct payments,
    // because the payment is judged by what actually lands in the treasury. Jupiter swaps must be untouched
    if (sha256(t.message) !== o.msgHash) {
      if (o.method === 'jupiter') throw new UserError('The wallet changed the swap transaction, nothing was sent. Try again, and if it keeps happening use another wallet', 400, 'tampered');
      o.walletModified = true; log(`[order ${o.id}] wallet modified the transaction before signing, checking the payment on-chain`);
    }
    const idx = signers(t).indexOf(wallet);
    if (idx < 0 || isZero(t.signatures[idx])) throw new UserError('The transaction is missing your wallet\'s signature');
    if (!verifySignatures(t, { requireAll: o.method !== 'jupiter' })) throw new UserError('A signature on the transaction is invalid');
    // only one request may send this order
    if (!(await S.set('send:' + o.id, 1, { nx: true, ex: 3600 }))) throw new UserError('This order was already sent', 409, 'state');
    o.status = 'submitted'; o.submittedAt = now(); await putO(o);
    try {
      if (o.method === 'jupiter') {
        const r = await jup.execute(raw.toString('base64'), o.requestId);
        if (r.status !== 'Success' || !r.signature) { o.status = 'failed'; o.error = friendlyChainError(r.error || `Jupiter code ${r.code}`); if (r.signature) o.signature = r.signature; await putO(o); return view(o); }
        o.signature = r.signature;
      } else {
        o.signature = b58enc(t.signatures[0]);
        await rpc.send(raw.toString('base64'));
      }
    } catch (e) {
      // the transaction may still have landed if the error was a timeout, so check before calling it failed
      if (o.signature && /timed out|fetch failed|ECONN/i.test(e.message)) { o.status = 'confirming'; await putO(o); await kick(o.id); return view((await getO(o.id)) || o); }
      o.status = 'failed'; o.error = friendlyChainError(e.message); await putO(o); return view(o);
    }
    o.status = 'confirming'; await putO(o);
    await kick(o.id);
    return view((await getO(o.id)) || o);
  }
  function friendlyChainError(m) {
    m = String(m || '');
    if (/insufficient (funds|lamports)|no record of a prior credit/i.test(m)) return 'Your wallet didn\'t have enough balance for this payment and network fee, nothing was charged';
    if (/blockhash not found|expired/i.test(m)) return 'The transaction expired before it reached the network, nothing was charged, try again';
    if (/slippage|price moved/i.test(m)) return 'The price moved during the swap, nothing was charged, try again';
    if (/already been processed/i.test(m)) return 'This transaction was already processed';
    return 'The network rejected the payment, nothing was charged (' + m.slice(0, 140) + ')';
  }

  // ---------- moving an order forward
  // advance() takes a lock on the order, then does the next step for its status. On Vercel it runs inside the
  // request (kick waits for it), on your own computer it runs in the background
  const WORKING = new Set(['submitted', 'confirming', 'paid', 'fulfilling']);
  async function kick(id) {
    if (cfg.serverless) return advance(id).catch((e) => log(`[order ${id}] ${e.stack || e.message}`));
    if (running.has(id)) return; running.set(id, 1);
    advance(id).catch((e) => log(`[order ${id}] ${e.stack || e.message}`)).finally(() => running.delete(id));
  }
  async function advance(id) {
    if (!(await S.set('lock:' + id, 1, { nx: true, ex: 280 }))) return false;
    try {
      for (let step = 0; step < 4; step++) {
        const o = await getO(id); if (!o) return false;
        if (o.status === 'submitted' || o.status === 'confirming') {
          if (!o.signature) { if (now() - (o.submittedAt || 0) > 120e3) { o.status = 'failed'; o.error = 'The payment was never sent, nothing was charged'; await putO(o); } return true; }
          if (!(await confirmStep(o))) return true;
        } else if (o.status === 'paid' || o.status === 'fulfilling') { if ((await fulfilStep(o)) === 'wait') { if (!cfg.serverless) setTimeout(() => kick(o.id), 5000); return true; } }
        else if (o.status === 'refund_due' && !o.refund) { await refundStep(o); return true; }
        else return true;
      }
    } finally { await S.del('lock:' + id).catch(() => {}); }
    return true;
  }
  // an order still working whose last step stopped (a closed request, a restart) gets moved on when it's read
  async function nudge(o) { if (WORKING.has(o.status) && now() - (o.submittedAt || o.createdAt) > 4000) await kick(o.id); }

  // wait for the payment to confirm, then check it really paid the treasury. Returns true when it moved on
  async function confirmStep(o) {
    const deadline = now() + (cfg.serverless ? 90e3 : 120e3);
    let txj = null;
    while (now() < deadline) {
      try {
        const [st] = await rpc.statuses([o.signature]);
        if (st && st.err) { o.status = 'failed'; o.error = friendlyChainError(JSON.stringify(st.err)); await putO(o); return false; }
        if (st && (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized')) { txj = await rpc.tx(o.signature); if (txj) break; }
      } catch (e) { log(`[confirm ${o.id}] ${e.message}`); }
      await sleep(cfg.mode === 'demo' ? 300 : 1500);
    }
    if (!txj) {
      // still inside its validity window: leave it confirming, the next read tries again
      if (o.lastValidBlockHeight) { const h = await rpc.blockHeight().catch(() => 0); if (!h || h <= o.lastValidBlockHeight) { if (!cfg.serverless) setTimeout(() => kick(o.id), 3000); return false; } }
      else if (now() - (o.submittedAt || 0) < 300e3) return false;
      o.status = 'failed'; o.error = 'The payment never confirmed on Solana, nothing was charged. If your wallet shows it as sent, contact support with this order id'; await putO(o); return false;
    }
    return checkPayment(o, txj);
  }
  async function checkPayment(o, txj) {
    const meta = txj.meta, msg = txj.transaction.message;
    const fail = async (m) => { o.status = 'failed'; o.error = m; await putO(o); return false; };
    if (meta.err) return fail(friendlyChainError(JSON.stringify(meta.err)));
    const keys = [...msg.accountKeys, ...(meta.loadedAddresses?.writable || []), ...(meta.loadedAddresses?.readonly || [])];
    const nSig = msg.header.numRequiredSignatures;
    if (!keys.slice(0, nSig).includes(o.wallet)) return fail('That transaction was not signed by your wallet');
    if (txj.blockTime && txj.blockTime * 1000 < o.createdAt - 120e3) return fail('That payment is older than this order');
    // a payment counts for one order only
    if (!(await S.set('sig:' + o.signature, o.id, { nx: true })) && (await S.get('sig:' + o.signature)) !== o.id) return fail('That payment was already used for another order');
    let received = 0n;
    if (o.method === 'sol') {
      const i = keys.indexOf(cfg.treasury);
      if (i >= 0) received = BigInt(meta.postBalances[i]) - BigInt(meta.preBalances[i]);
    } else {
      const sum = (arr) => (arr || []).filter((b) => b.owner === cfg.treasury && b.mint === cfg.usdcMint).reduce((s, b) => s + BigInt(b.uiTokenAmount.amount), 0n);
      received = sum(meta.postTokenBalances) - sum(meta.preTokenBalances);
    }
    o.received = received.toString(); o.receivedDisplay = o.method === 'sol' ? fmtUnits(received, 9) + ' SOL' : fmtUnits(received, 6) + ' USDC';
    const expect = BigInt(o.expect), ok = o.method === 'jupiter' ? received * 100n >= expect * 99n : received >= expect;
    if (!ok) {
      o.status = received > 0n ? 'refund_due' : 'failed';
      o.error = received > 0n ? `The swap delivered ${o.receivedDisplay}, less than the card needs, so it will be refunded` : 'The treasury received nothing from this transaction';
      await putO(o); return received > 0n;
    }
    o.status = 'paid'; o.paidAt = now(); await putO(o);
    return true;
  }

  function boxRoll(o) {
    const h = crypto.createHmac('sha256', Buffer.from(o.box.serverSeed, 'hex')).update(`${o.box.clientSeed}:${o.id}`).digest();
    const roll = h.readUIntBE(0, 6) / 2 ** 48;
    let acc = 0, value = BOX_ODDS.at(-1)[0];
    for (const [v, p] of BOX_ODDS) { acc += p; if (roll < acc) { value = v; break; } }
    return { roll, value };
  }

  // the code for an order, from whichever supplier is set. Returns 'wait' while it's still on its way
  async function getCode(o) {
    if (supplier.kind === 'reloadly') {
      if (!o.supplier) {
        const r = await supplier.order({ brand: o.brand, value: o.value, customIdentifier: 'qift-' + o.id });
        o.supplier = { transactionId: r.transactionId, productId: r.productId, cost: r.cost, currency: r.currency }; await putO(o);
      }
      return supplier.codes(o.supplier.transactionId);
    }
    const item = catalog[o.brand];
    if (!o.supplier) {
      if (!item || !item.values.includes(o.value)) throw new CrError(`${o.brand} $${o.value} isn't available from the supplier right now`, { code: 'NOT_AVAILABLE' });
      if (supplier.pays !== false && !payerKp) throw new CrError('The card wallet key is not set (TREASURY_SECRET)', { code: 'CONFIG' });
      const r = await supplier.create(item, o.value, { ref: o.id });
      o.supplier = { kind: supplier.kind, orderId: r.id, token: r.token, payTo: r.payTo, amount: r.amount }; await putO(o);
    }
    if (supplier.pays !== false && o.supplier.payTo) await paySupplier(o);
    const deadline = now() + (cfg.serverless ? 100e3 : 600e3);
    while (now() < deadline) {
      const g = await supplier.get(o.supplier.orderId, o.supplier.token);
      o.supplier.state = g.state;
      if (g.state === CR_DONE && (g.code || g.url)) { await putO(o); return { code: g.code, pin: g.pin, url: g.url }; }
      if (CR_FAILED.has(g.state)) throw new CrError(`order ${g.state}${g.failure ? ': ' + g.failure : ''}`, { code: 'CR_' + g.state });
      if (g.state === CR_REVIEW) throw new CrError('manual review', { code: 'REVIEW' });
      await putO(o);
      await sleep(cfg.mode === 'demo' ? 400 : 5000);
    }
    return 'wait';
  }

  // sends the supplier's exact USDC amount from the card wallet. The signed transaction is saved before it's sent,
  // so a retry resends the same transaction and can never pay twice
  async function paySupplier(o) {
    const sp = o.supplier;
    if (sp.paid) return;
    if (!sp.raw) {
      const amount = BigInt(Math.ceil(Number(sp.amount) * 1e6 - 1e-6));
      const src = (await rpc.tokenAccounts(payerKp.address, cfg.usdcMint)).find((a) => a.amount >= amount);
      if (!src) throw new CrError(`The card wallet has less than ${sp.amount} USDC, top it up`, { code: 'LOW_BALANCE' });
      const dest = ata(sp.payTo, cfg.usdcMint, src.program);
      const { blockhash, lastValidBlockHeight } = await rpc.blockhash();
      const { tx } = buildTx({ feePayer: payerKp.address, recentBlockhash: blockhash, instructions: [
        ix.createAtaIdempotent(payerKp.address, dest, sp.payTo, cfg.usdcMint, src.program),
        ix.transferChecked(src.pubkey, cfg.usdcMint, dest, payerKp.address, amount, 6, src.program),
        ix.memo(`qift:${o.id}`),
      ] });
      const signed = signTx(tx, payerKp);
      sp.raw = Buffer.from(signed).toString('base64'); sp.paySig = txSignature(signed); sp.payValidUntil = lastValidBlockHeight;
      await putO(o);
    }
    for (let i = 0; i < 40; i++) {
      const [st] = await rpc.statuses([sp.paySig]).catch(() => [null]);
      if (st && st.err) throw new CrError('The payment to the supplier failed on Solana: ' + JSON.stringify(st.err), { code: 'PAY_FAILED' });
      if (st && (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized')) { sp.paid = true; await putO(o); log(`[order ${o.id}] paid the supplier ${sp.amount} USDC`); return; }
      if (i % 5 === 0) {
        const h = await rpc.blockHeight().catch(() => 0);
        if (h && h > sp.payValidUntil) {
          // never landed: safe to build a fresh one
          if (!st) { delete sp.raw; delete sp.paySig; await putO(o); return paySupplier(o); }
        } else await rpc.send(sp.raw).catch((e) => log(`[order ${o.id}] supplier payment send: ${e.message}`));
      }
      await sleep(cfg.mode === 'demo' ? 200 : 1500);
    }
    throw new CrError('The payment to the supplier hasn\'t confirmed yet', { code: 'NETWORK', retryable: true });
  }

  async function fulfilStep(o) {
    await initSigner();
    if (!Object.keys(catalog).length) await loadCatalog({ fresh: false }).catch(() => {});
    if (o.kind === 'box' && o.box.value == null) { Object.assign(o.box, boxRoll(o)); o.value = o.box.value; }
    o.status = 'fulfilling'; await putO(o);
    for (let attempt = 0; ; attempt++) {
      try {
        const c = await getCode(o);
        if (c === 'wait') return 'wait';
        const v = await vault(o.wallet);
        const ek = new Uint8Array(Buffer.from(v.ek, 'base64'));
        o.sealed = sealTo(ek, o.id, { code: c.code, pin: c.pin, url: c.url, brand: o.brand, value: o.value, redeem: catalog[o.brand]?.redeem || '' });
        o.codeHash = sha256(`qift-code:${o.id}:${c.code}:${c.pin}`);
        const payload = {
          v: 1, id: o.id, wallet: o.wallet, kind: o.kind, brand: o.brand, value: o.value, currency: 'USD',
          paid: { token: o.token, amount: o.payDisplay, usd: o.payUsd, tx: o.signature, cluster: cfg.cluster },
          codeHash: o.codeHash, sealedTo: v.fp, issuedAt: new Date().toISOString(), server: signer.fingerprint,
          box: o.box ? { commit: o.box.commit, serverSeed: o.box.serverSeed, clientSeed: o.box.clientSeed, roll: o.box.roll, odds: o.box.odds } : undefined,
        };
        o.receipt = { payload, signature: signer.sign(payload, 'qift-receipt-v1') };
        o.status = 'sealed'; o.sealedAt = now(); await putO(o);
        await S.lpush('sealed', o.id);
        log(`[order ${o.id}] sealed ${o.brand} $${o.value}`);
        return;
      } catch (e) {
        const se = e instanceof SupplierError || e instanceof CrError ? e : null;
        if (e.code === 'REVIEW') { o.status = 'needs_review'; o.error = 'The supplier is checking this order by hand, your code will appear here, nothing is lost'; await putO(o); return; }
        if (e.code === 'PAY_UNKNOWN') { o.status = 'needs_review'; o.error = 'Your card is taking longer than usual, support has been flagged and nothing is lost'; await putO(o); return; }
        log(`[fulfil ${o.id}] attempt ${attempt + 1}: ${e.message}`);
        if (se?.code === 'DUPLICATED_CUSTOM_IDENTIFIER') { o.status = 'needs_review'; o.error = 'Your card is taking longer than usual, support has been flagged and nothing is lost'; await putO(o); return; }
        if ((se && !se.retryable) || attempt >= 4) {
          if (o.supplier && supplier.kind === 'reloadly') { o.status = 'needs_review'; o.error = 'The supplier issued your card but the code is delayed, it will appear here, nothing is lost'; await putO(o); return; }
          o.status = 'refund_due'; o.error = `The supplier couldn't deliver this card (${e.message}), your payment will be refunded`; await putO(o); return;
        }
        await sleep(2000 * (attempt + 1));
      }
    }
  }

  // send the received amount back from the treasury
  async function refundStep(o, { force = false } = {}) {
    if (!o || o.status !== 'refund_due') return o;
    const amount = BigInt(o.received || 0);
    o.refund = o.refund?.status === 'manual' ? { ...o.refund, status: 'pending' } : o.refund || { status: 'pending', display: o.receivedDisplay };
    if (!treasuryKp || (!cfg.autoRefund && !force)) { o.refund.status = 'manual'; await putO(o); return o; }
    if (!(await S.set('refund:' + o.id, 1, { nx: true }))) { o.refund.status = 'manual'; o.refund.error = 'A refund was already started for this order, check the treasury before sending another'; await putO(o); return o; }
    try {
      const { blockhash } = await rpc.blockhash();
      const ins = [];
      if (o.method === 'sol') ins.push(ix.transfer(treasuryKp.address, o.wallet, amount - 5000n > 0n ? amount - 5000n : amount));
      else {
        const src = (await rpc.tokenAccounts(treasuryKp.address, cfg.usdcMint)).find((a) => a.amount >= amount);
        if (!src) throw new Error('treasury has too little USDC');
        const dest = ata(o.wallet, cfg.usdcMint);
        ins.push(ix.createAtaIdempotent(treasuryKp.address, dest, o.wallet, cfg.usdcMint), ix.transferChecked(src.pubkey, cfg.usdcMint, dest, treasuryKp.address, amount, 6, src.program));
      }
      ins.push(ix.memo(`qift-refund:${o.id}`));
      const { tx } = buildTx({ feePayer: treasuryKp.address, recentBlockhash: blockhash, instructions: ins });
      const signed = signTx(tx, treasuryKp);
      const sig = await rpc.send(Buffer.from(signed).toString('base64'));
      o.refund = { ...o.refund, status: 'sent', signature: sig }; await putO(o);
      for (let i = 0; i < 60; i++) {
        const [st] = await rpc.statuses([sig]).catch(() => [null]);
        if (st && !st.err && st.confirmationStatus) { o.refund.status = 'confirmed'; o.status = 'refunded'; await putO(o); log(`[order ${o.id}] refunded ${o.receivedDisplay}`); return o; }
        await sleep(cfg.mode === 'demo' ? 200 : 2000);
      }
    } catch (e) { log(`[refund ${o.id}] ${e.message}`); o.refund.status = 'manual'; o.refund.error = e.message; await putO(o); }
    return o;
  }
  async function refundNow(id) {
    const o = await getO(id); if (!o) throw new UserError('Order not found', 404, 'not_found');
    if (o.status !== 'refund_due') throw new UserError(`This order is ${o.status}, only orders waiting for a refund can be refunded`, 409, 'state');
    if (o.refund?.signature) throw new UserError('A refund was already sent for this order: ' + o.refund.signature + ', check it on Solscan before doing anything else', 409, 'state');
    await S.del('refund:' + o.id);
    return view(await refundStep(o, { force: true }));
  }

  // a refund you sent yourself from the treasury wallet: record it on the order so the buyer sees it
  async function markRefunded(id, signature) {
    const o = await getO(id); if (!o) throw new UserError('Order not found', 404, 'not_found');
    if (o.status !== 'refund_due') throw new UserError(`This order is ${o.status}, only orders waiting for a refund can be marked refunded`, 409, 'state');
    if (!/^[1-9A-HJ-NP-Za-km-z]{60,100}$/.test(String(signature || ''))) throw new UserError('Paste the refund transaction signature from Solscan or Phantom');
    const [st] = await rpc.statuses([signature]).catch(() => [null]);
    if (!st || st.err) throw new UserError('That transaction isn\'t confirmed on Solana, check the signature', 400, 'not_found');
    o.refund = { ...(o.refund || {}), status: 'confirmed', signature, display: o.receivedDisplay, manual: true };
    o.status = 'refunded'; await putO(o);
    return view(o);
  }

  // ---------- codes and receipts
  async function openCode(wallet, id) {
    const o = await getOrder(wallet, id);
    if (o.status !== 'sealed') throw new UserError('This code isn\'t ready yet', 409, 'state');
    if (!o.openedAt) { o.openedAt = now(); await putO(o); }
    return { sealed: o.sealed, receipt: o.receipt, openedAt: o.openedAt };
  }
  async function status(id) {
    await initSigner();
    const o = await getO(String(id).slice(0, 40));
    if (!o || !o.receipt) throw new UserError('No receipt with that id', 404, 'not_found');
    const body = { v: 1, id: o.id, state: o.openedAt ? 'opened' : 'sealed', openedAt: o.openedAt ? new Date(o.openedAt).toISOString() : null, checkedAt: new Date().toISOString(), server: signer.fingerprint };
    return { status: body, signature: signer.sign(body, 'qift-status-v1') };
  }

  // after a restart on your own computer, pick up orders that were mid-way
  async function resume() {
    for (const id of await S.lrange('oall', 0, 199)) {
      const o = await getO(id); if (!o) continue;
      if (WORKING.has(o.status) || (o.status === 'refund_due' && !o.refund)) {
        if ((o.status === 'submitted' || o.status === 'confirming') && !o.signature) { o.status = 'failed'; o.error = 'The server restarted before the payment was sent, nothing was charged'; await putO(o); continue; }
        await S.del('lock:' + id); kick(id);
      }
    }
  }

  // ---------- public proof: counts and recent paid orders, anyone can check them on Solscan
  let proofCache = { at: 0, v: null };
  async function proof() {
    if (proofCache.v && now() - proofCache.at < 5e3) return proofCache.v;
    const ids = await S.lrange('sealed', 0, 499);
    const os = (await S.mget(ids.map((i) => 'o:' + i))).filter(Boolean);
    const v = {
      mode: cfg.mode, cluster: cfg.cluster, treasury: cfg.treasury, explorer: cfg.explorer, source: cfg.sourceUrl || null, receiptKey: (await initSigner()).fingerprint,
      sealed: os.length, sealedUsd: os.reduce((s, o) => s + (o.value || 0), 0),
      recent: os.slice(0, 12).map((o) => ({ id: o.id, kind: o.kind, brand: o.brand, value: o.value, token: o.token, paid: o.payDisplay, at: o.sealedAt, tx: o.signature })),
      buybacks: (((await S.get('meta')) || {}).buybacks || []).slice(-12).reverse(),
      autoRefund: !!(cfg.autoRefund && treasuryKp),
    };
    proofCache = { at: now(), v }; return v;
  }

  // ---------- operator tools
  async function allOrders(n = 500) { const ids = await S.lrange('oall', 0, n - 1); return (await S.mget(ids.map((i) => 'o:' + i))).filter(Boolean); }
  async function stats() {
    const os = await allOrders(), by = {}, meta = (await S.get('meta')) || {};
    for (const o of os) by[o.status] = (by[o.status] || 0) + 1;
    const sealed = os.filter((o) => o.status === 'sealed');
    return { orders: by, sealedUsd: sealed.reduce((s, o) => s + (o.value || 0), 0), feesUsd: Math.round(sealed.reduce((s, o) => s + o.feeUsd, 0) * 100) / 100, boughtBackUsd: meta.boughtBackUsd || 0, buybacks: meta.buybacks || [] };
  }
  async function adminOrders(st) { return (await allOrders()).filter((o) => !st || o.status === st).slice(0, 200).map((o) => ({ ...view(o), wallet: o.wallet, received: o.receivedDisplay || null, supplier: o.supplier || null })); }
  async function buyback(usd, { dry = false } = {}) {
    if (!cfg.qiftMint) throw new UserError('Set QIFT_MINT first, there is no token to buy back yet');
    if (!treasuryKp) throw new UserError('Buybacks need TREASURY_SECRET so the server can sign from the treasury');
    usd = Number(usd); if (!(usd > 0)) throw new UserError('Give a USD amount above 0');
    const st = await stats(), room = st.feesUsd - st.boughtBackUsd;
    if (usd > room + 1e-9) throw new UserError(`Only $${room.toFixed(2)} of fees haven't been used for buybacks yet`);
    const amount = BigInt(Math.floor(usd * 1e6));
    const q = await jup.order({ inputMint: cfg.usdcMint, outputMint: cfg.qiftMint, amount: amount.toString(), taker: treasuryKp.address });
    if (!q.transaction) throw new UserError('Jupiter could not route USDC to $QIFT: ' + (q.errorMessage || 'no route'));
    if (dry) return { dry: true, usd, expectQift: q.outAmount };
    const signed = signTx(Buffer.from(q.transaction, 'base64'), treasuryKp);
    const r = await jup.execute(Buffer.from(signed).toString('base64'), q.requestId);
    if (r.status !== 'Success') throw new UserError('Buyback swap failed: ' + (r.error || r.code));
    const meta = (await S.get('meta')) || {};
    meta.boughtBackUsd = Math.round(((meta.boughtBackUsd || 0) + usd) * 100) / 100;
    (meta.buybacks ||= []).push({ at: now(), usd, qift: r.totalOutputAmount, signature: r.signature }); await S.set('meta', meta);
    return { usd, qift: r.totalOutputAmount, signature: r.signature };
  }

  return {
    stats, adminOrders, buyback, refundNow, markRefunded, cfg, rpc, store: S, initSigner, get signer() { return signer; }, initTokens, loadCatalog, publicConfig, prices, nonce, login, session, logout, setVault, vault,
    balances, tier, createOrder, submit, listOrders, tokenInfo,
    getOrder: async (w, id) => { let o = await getOrder(w, id); if (WORKING.has(o.status)) { await nudge(o); o = await getOrder(w, id); } return view(o, true); },
    openCode, status, proof, resume, supplier, payerKp, get tokens() { return tokens; }, get catalog() { return catalog; }, treasuryKp,
  };
}
