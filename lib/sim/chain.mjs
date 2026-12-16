// A small local Solana simulator for demo mode and tests. It verifies real ed25519 signatures,
// enforces blockhash expiry, and executes System transfers, SPL TransferChecked, ATA creation and Memo
import crypto from 'node:crypto';
import { parseTx, verifySignatures, signers, b58enc, b58dec, ata, PROGRAMS, txSignature } from '../solana.mjs';

const FEE = 5000, RENT_TOKEN = 2039280;
const rd64 = (d, o) => Buffer.from(d).readBigUInt64LE(o), rd32 = (d, o) => Buffer.from(d).readUInt32LE(o);

export function createChain({ blockMs = 400 } = {}) {
  const st = { lamports: new Map(), tokens: new Map(), mints: new Map() };
  const txs = new Map(), hashes = new Map(); // blockhash -> height
  const t0 = Date.now();
  const height = () => 1000 + Math.floor((Date.now() - t0) / blockMs);
  let lastHash = null, lastHashH = -1;
  function latest() {
    const h = height();
    if (h !== lastHashH) { lastHash = b58enc(crypto.randomBytes(32)); lastHashH = h; hashes.set(lastHash, h); }
    return { blockhash: lastHash, lastValidBlockHeight: h + 150 };
  }
  const bal = (a) => st.lamports.get(a) || 0;
  function createMint(decimals, address = b58enc(crypto.randomBytes(32))) { st.mints.set(address, { decimals, program: PROGRAMS.token }); return address; }
  function ensureAta(owner, mint) {
    const a = ata(owner, mint);
    if (!st.tokens.has(a)) st.tokens.set(a, { mint, owner, amount: 0n });
    return a;
  }
  function mintTo(owner, mint, amount) { const a = ensureAta(owner, mint); st.tokens.get(a).amount += BigInt(amount); return a; }
  function airdrop(a, lamports) { st.lamports.set(a, bal(a) + Number(lamports)); }

  function snapshotBalances(keys) {
    return {
      lam: keys.map((k) => bal(k)),
      tok: keys.map((k, i) => (st.tokens.has(k) ? { accountIndex: i, mint: st.tokens.get(k).mint, owner: st.tokens.get(k).owner, programId: PROGRAMS.token, uiTokenAmount: ui(st.tokens.get(k)) } : null)).filter(Boolean),
    };
  }
  function ui(acc) { const d = st.mints.get(acc.mint).decimals; return { amount: acc.amount.toString(), decimals: d, uiAmount: Number(acc.amount) / 10 ** d, uiAmountString: String(Number(acc.amount) / 10 ** d) }; }

  function execute(raw) {
    const t = parseTx(raw);
    if (t.version !== 'legacy') throw rpcErr(-32602, 'local chain only accepts legacy transactions');
    if (!verifySignatures(t)) throw rpcErr(-32003, 'Transaction signature verification failure');
    const sig = b58enc(t.signatures[0]);
    if (txs.has(sig)) throw rpcErr(-32002, 'Transaction simulation failed: This transaction has already been processed');
    const bh = hashes.get(t.recentBlockhash);
    if (bh === undefined || height() > bh + 150) throw rpcErr(-32002, 'Transaction simulation failed: Blockhash not found');
    const keys = t.keys, sset = new Set(signers(t)), nSig = t.header.numRequiredSignatures;
    const writable = (i) => (i < nSig ? i < nSig - t.header.numReadonlySigned : i < keys.length - t.header.numReadonlyUnsigned);
    // work on copies
    const lam = new Map(st.lamports), tok = new Map([...st.tokens].map(([k, v]) => [k, { ...v }]));
    const pre = snapshotBalances(keys);
    const logs = [];
    const fail = (m) => { const e = rpcErr(-32002, 'Transaction simulation failed: ' + m); e.data = { logs: [...logs, m] }; throw e; };
    const feePayer = keys[0], fee = FEE * nSig;
    if ((lam.get(feePayer) || 0) < fee) fail('Attempt to debit an account but found no record of a prior credit');
    lam.set(feePayer, lam.get(feePayer) - fee);
    for (const ins of t.instructions) {
      const prog = keys[ins.programIdIndex], acc = ins.accounts.map((i) => keys[i]), d = ins.data;
      const needW = (j) => { if (!writable(ins.accounts[j])) fail('account must be writable'); };
      logs.push(`Program ${prog} invoke [1]`);
      if (prog === PROGRAMS.system) {
        if (rd32(d, 0) !== 2) fail('unsupported system instruction');
        const lamports = Number(rd64(d, 4)), [from, to] = acc;
        if (!sset.has(from)) fail('missing required signature for instruction'); needW(0); needW(1);
        if ((lam.get(from) || 0) < lamports) fail('Transfer: insufficient lamports ' + (lam.get(from) || 0) + ', need ' + lamports);
        lam.set(from, lam.get(from) - lamports); lam.set(to, (lam.get(to) || 0) + lamports);
      } else if (prog === PROGRAMS.token) {
        if (d[0] !== 12) fail('unsupported token instruction');
        const amount = rd64(d, 1), decimals = d[9], [src, mint, dst, owner] = acc;
        const s = tok.get(src), x = tok.get(dst), m = st.mints.get(mint);
        if (!s || !x || !m) fail('Error: invalid account data for instruction');
        if (!sset.has(owner) || s.owner !== owner) fail('Error: owner does not match');
        if (s.mint !== mint || x.mint !== mint) fail('Error: Account not associated with this Mint');
        if (m.decimals !== decimals) fail('Error: decimals mismatch');
        if (s.amount < amount) fail('Error: insufficient funds');
        needW(0); needW(2);
        s.amount -= amount; x.amount += amount;
      } else if (prog === PROGRAMS.ata) {
        const [payer, addr, owner, mint] = acc;
        if (ata(owner, mint) !== addr) fail('Provided seeds do not result in a valid address');
        if (!tok.has(addr)) {
          if ((lam.get(payer) || 0) < RENT_TOKEN) fail('insufficient lamports for rent');
          lam.set(payer, lam.get(payer) - RENT_TOKEN); tok.set(addr, { mint, owner, amount: 0n });
        }
      } else if (prog === PROGRAMS.memo) {
        logs.push(`Program log: Memo (len ${d.length}): "${new TextDecoder().decode(d)}"`);
      } else if (prog === PROGRAMS.computeBudget) { /* ignored */ }
      else fail('unknown program ' + prog);
      logs.push(`Program ${prog} success`);
    }
    st.lamports = lam; st.tokens = tok;
    const post = snapshotBalances(keys), slot = height();
    txs.set(sig, {
      slot, blockTime: Math.floor(Date.now() / 1000),
      transaction: { signatures: t.signatures.map(b58enc), message: { accountKeys: keys, header: t.header, recentBlockhash: t.recentBlockhash, instructions: t.instructions.map((i) => ({ programIdIndex: i.programIdIndex, accounts: i.accounts, data: b58enc(i.data) })) } },
      meta: { err: null, fee, preBalances: pre.lam, postBalances: post.lam, preTokenBalances: pre.tok, postTokenBalances: post.tok, logMessages: logs, loadedAddresses: { writable: [], readonly: [] } },
      version: 'legacy',
    });
    return sig;
  }
  function rpcErr(code, message) { return Object.assign(new Error(message), { rpcCode: code }); }

  function handle(method, p = []) {
    switch (method) {
      case 'getLatestBlockhash': return { context: { slot: height() }, value: latest() };
      case 'getBlockHeight': return height();
      case 'getBalance': return { context: { slot: height() }, value: bal(p[0]) };
      case 'getTokenAccountsByOwner': {
        const owner = p[0], mint = p[1]?.mint;
        if (p[1]?.programId && p[1].programId !== PROGRAMS.token) return { context: { slot: height() }, value: [] };
        const out = [...st.tokens].filter(([, v]) => v.owner === owner && (!mint || v.mint === mint))
          .map(([k, v]) => ({ pubkey: k, account: { owner: PROGRAMS.token, lamports: RENT_TOKEN, data: { program: 'spl-token', parsed: { type: 'account', info: { mint: v.mint, owner: v.owner, tokenAmount: ui(v) } } } } }));
        return { context: { slot: height() }, value: out };
      }
      case 'sendTransaction': {
        const raw = p[1]?.encoding === 'base64' ? Buffer.from(p[0], 'base64') : b58dec(p[0]);
        return execute(raw);
      }
      case 'getSignatureStatuses': return { context: { slot: height() }, value: p[0].map((s) => (txs.has(s) ? { slot: txs.get(s).slot, confirmations: null, err: null, confirmationStatus: 'finalized' } : null)) };
      case 'getTransaction': return txs.get(p[0]) || null;
      case 'requestAirdrop': airdrop(p[0], p[1]); return b58enc(crypto.randomBytes(64));
      case 'getHealth': return 'ok';
      default: throw rpcErr(-32601, 'Method not found: ' + method);
    }
  }
  async function http(body) {
    try { return { jsonrpc: '2.0', id: body.id, result: handle(body.method, body.params) }; }
    catch (e) { return { jsonrpc: '2.0', id: body.id, error: { code: e.rpcCode || -32000, message: e.message, data: e.data } }; }
  }
  return { st, http, handle, createMint, mintTo, airdrop, ensureAta, execute, latest, bal, txSignature };
}
