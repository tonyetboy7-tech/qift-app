// Local stand-in for Jupiter's Swap API v2, Price API v3 and Tokens API v2, backed by the local chain.
// A pool wallet co-signs each swap, the way JupiterZ market makers do
import crypto from 'node:crypto';
import { buildTx, ix, newKeypair, signTx, parseTx, ata, PROGRAMS, b58enc } from '../solana.mjs';

export const WSOL = 'So11111111111111111111111111111111111111112';

export function createJupiter(chain, tokens /* [{symbol, mint, decimals, usdPrice}] */) {
  const pool = newKeypair();
  chain.airdrop(pool.address, 1000e9);
  for (const t of tokens) if (t.mint !== WSOL) chain.mintTo(pool.address, t.mint, BigInt(Math.round(1e9 / t.usdPrice * 10 ** t.decimals)));
  const bySym = new Map(tokens.map((t) => [t.symbol.toUpperCase(), t])), byMint = new Map(tokens.map((t) => [t.mint, t]));
  const pending = new Map();

  function order(q) {
    const tin = byMint.get(q.inputMint), tout = byMint.get(q.outputMint);
    if (!tin || !tout) return [400, { error: 'Token not tradable', errorCode: 'TOKEN_NOT_TRADABLE' }];
    const amount = BigInt(q.amount || 0);
    if (amount <= 0n) return [400, { error: 'amount must be positive' }];
    const inUsd = Number(amount) / 10 ** tin.decimals * tin.usdPrice;
    const out = BigInt(Math.floor(inUsd * 0.997 / tout.usdPrice * 10 ** tout.decimals));
    const base = { inputMint: tin.mint, outputMint: tout.mint, inAmount: amount.toString(), outAmount: out.toString(), router: 'jupiterz', mode: 'ultra', feeBps: 0, slippageBps: 50, priceImpactPct: '0.003', swapType: 'rfq', gasless: false };
    if (!q.taker) return [200, { ...base, transaction: null, requestId: crypto.randomUUID() }];
    const taker = q.taker, receiver = q.receiver || q.taker;
    const ins = [];
    if (tin.mint === WSOL) ins.push(ix.transfer(taker, pool.address, amount));
    else {
      const src = [...chain.st.tokens].find(([, v]) => v.owner === taker && v.mint === tin.mint)?.[0];
      if (!src || chain.st.tokens.get(src).amount < amount) return [200, { ...base, transaction: '', errorCode: 1, errorMessage: 'Insufficient funds' }];
      ins.push(ix.transferChecked(src, tin.mint, chain.ensureAta(pool.address, tin.mint), taker, amount, tin.decimals));
    }
    if (tout.mint === WSOL) ins.push(ix.transfer(pool.address, receiver, out));
    else {
      const dst = ata(receiver, tout.mint);
      ins.push(ix.createAtaIdempotent(taker, dst, receiver, tout.mint));
      ins.push(ix.transferChecked(chain.ensureAta(pool.address, tout.mint), tout.mint, dst, pool.address, out, tout.decimals));
    }
    const { blockhash, lastValidBlockHeight } = chain.latest();
    const { tx } = buildTx({ feePayer: taker, recentBlockhash: blockhash, instructions: ins });
    const signed = signTx(tx, pool), requestId = crypto.randomUUID();
    pending.set(requestId, { inAmount: amount, outAmount: out, exp: Date.now() + 120000 });
    return [200, { ...base, transaction: Buffer.from(signed).toString('base64'), requestId, lastValidBlockHeight, signatureFeePayer: taker, prioritizationFeeLamports: 0 }];
  }
  function execute(b) {
    const p = pending.get(b.requestId);
    if (!p || p.exp < Date.now()) return [200, { status: 'Failed', code: -1, error: 'Order not found or expired, request a new order' }];
    try {
      const raw = Buffer.from(b.signedTransaction, 'base64'); parseTx(raw);
      const signature = chain.execute(raw); pending.delete(b.requestId);
      return [200, { status: 'Success', code: 0, signature, slot: '1', totalInputAmount: p.inAmount.toString(), totalOutputAmount: p.outAmount.toString(), inputAmountResult: p.inAmount.toString(), outputAmountResult: p.outAmount.toString() }];
    } catch (e) { return [200, { status: 'Failed', code: -1005, error: e.message }]; }
  }
  function route(method, path, query, body) {
    if (path === '/swap/v2/order' && method === 'GET') return order(query);
    if (path === '/swap/v2/execute' && method === 'POST') return execute(body || {});
    if (path === '/price/v3' && method === 'GET') {
      const out = {}; for (const id of String(query.ids || '').split(',')) { const t = byMint.get(id); if (t) out[id] = { usdPrice: t.usdPrice, decimals: t.decimals, blockId: 1, priceChange24h: 0 }; }
      return [200, out];
    }
    if (path === '/tokens/v2/search' && method === 'GET') {
      const q = String(query.query || '').toUpperCase(), t = bySym.get(q) || byMint.get(query.query);
      return [200, t ? [{ id: t.mint, symbol: t.symbol, name: t.symbol, decimals: t.decimals, isVerified: true, usdPrice: t.usdPrice, liquidity: 1e7, organicScore: 90 }] : []];
    }
    return [404, { error: 'not found' }];
  }
  return { route, pool };
}
