// Minimal Solana toolkit: base58, keys, PDAs, legacy transaction building and parsing. No dependencies
import crypto from 'node:crypto';

const A = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const AM = Object.fromEntries([...A].map((c, i) => [c, i]));
export function b58enc(bytes) {
  bytes = Uint8Array.from(bytes); let z = 0; while (z < bytes.length && bytes[z] === 0) z++;
  let n = 0n; for (const b of bytes) n = n * 256n + BigInt(b);
  let s = ''; while (n > 0n) { s = A[Number(n % 58n)] + s; n /= 58n; }
  return '1'.repeat(z) + s;
}
export function b58dec(str) {
  if (typeof str !== 'string' || !str.length) throw new Error('empty base58');
  let z = 0; while (z < str.length && str[z] === '1') z++;
  let n = 0n; for (const c of str) { const v = AM[c]; if (v === undefined) throw new Error('bad base58 character'); n = n * 58n + BigInt(v); }
  const out = []; while (n > 0n) { out.unshift(Number(n % 256n)); n /= 256n; }
  return new Uint8Array([...new Array(z).fill(0), ...out]);
}
export const isAddress = (s) => { try { return b58dec(s).length === 32; } catch { return false; } };
export const pk = (s) => { const b = b58dec(s); if (b.length !== 32) throw new Error('not a 32 byte address: ' + s); return b; };

// ---------- ed25519 via node:crypto
const SPKI = Buffer.from('302a300506032b6570032100', 'hex'), PKCS8 = Buffer.from('302e020100300506032b657004220420', 'hex');
export function edVerify(pubkey, msg, sig) {
  try { return crypto.verify(null, Buffer.from(msg), crypto.createPublicKey({ key: Buffer.concat([SPKI, Buffer.from(pubkey)]), format: 'der', type: 'spki' }), Buffer.from(sig)); }
  catch { return false; }
}
export function keypairFromSeed(seed32) {
  const priv = crypto.createPrivateKey({ key: Buffer.concat([PKCS8, Buffer.from(seed32)]), format: 'der', type: 'pkcs8' });
  const pub = crypto.createPublicKey(priv).export({ format: 'der', type: 'spki' }).subarray(12);
  return { publicKey: new Uint8Array(pub), seed: Uint8Array.from(seed32), sign: (m) => new Uint8Array(crypto.sign(null, Buffer.from(m), priv)), address: b58enc(pub) };
}
export const newKeypair = () => keypairFromSeed(crypto.randomBytes(32));
// accepts base58 of 64 byte secret (solana-keygen style) or a JSON array
export function keypairFromSecret(s) {
  let b; s = String(s).trim();
  b = s.startsWith('[') ? Uint8Array.from(JSON.parse(s)) : b58dec(s);
  if (b.length !== 64 && b.length !== 32) throw new Error('secret key must be 64 bytes');
  const kp = keypairFromSeed(b.subarray(0, 32));
  if (b.length === 64 && b58enc(b.subarray(32)) !== kp.address) throw new Error('secret key does not match its public key');
  return kp;
}

// ---------- is a 32-byte string a valid ed25519 point (needed for PDAs)
const P = 2n ** 255n - 19n, Dc = (-121665n * inv(121666n)) % P;
function mod(a) { a %= P; return a < 0n ? a + P : a; }
function pw(b, e) { let r = 1n; b = mod(b); while (e > 0n) { if (e & 1n) r = r * b % P; b = b * b % P; e >>= 1n; } return r; }
function inv(a) { return pw(a, P - 2n); }
export function isOnCurve(bytes) {
  const b = Uint8Array.from(bytes); const sign = b[31] >> 7; b[31] &= 127;
  let y = 0n; for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(b[i]);
  if (y >= P) return false;
  const y2 = y * y % P, u = mod(y2 - 1n), v = mod(Dc * y2 + 1n);
  const x2 = u * inv(v) % P;
  if (x2 === 0n) return sign === 0;
  return pw(x2, (P - 1n) / 2n) === 1n; // quadratic residue => a square root exists
}
export function findPDA(seeds, programId) {
  const prog = pk(programId);
  for (let bump = 255; bump >= 0; bump--) {
    const h = crypto.createHash('sha256');
    for (const s of seeds) h.update(Buffer.from(s));
    h.update(Buffer.from([bump])); h.update(Buffer.from(prog)); h.update('ProgramDerivedAddress');
    const out = new Uint8Array(h.digest());
    if (!isOnCurve(out)) return [b58enc(out), bump];
  }
  throw new Error('no PDA found');
}
export const PROGRAMS = {
  system: '11111111111111111111111111111111',
  token: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  token2022: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
  ata: 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
  memo: 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr',
  computeBudget: 'ComputeBudget111111111111111111111111111111',
};
export const ata = (owner, mint, tokenProgram = PROGRAMS.token) => findPDA([pk(owner), pk(tokenProgram), pk(mint)], PROGRAMS.ata)[0];

// ---------- encoding helpers
export function cu16(n) { const o = []; for (;;) { let b = n & 0x7f; n >>= 7; if (n) { o.push(b | 0x80); } else { o.push(b); break; } } return o; }
function readCu16(buf, o) { let v = 0, s = 0; for (;;) { const b = buf[o++]; v |= (b & 0x7f) << s; if (!(b & 0x80)) break; s += 7; } return [v, o]; }
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return [...b]; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return [...b]; };

// instruction: { programId, keys: [{pubkey, isSigner, isWritable}], data: Uint8Array }
export const ix = {
  transfer: (from, to, lamports) => ({ programId: PROGRAMS.system, keys: [{ pubkey: from, isSigner: true, isWritable: true }, { pubkey: to, isSigner: false, isWritable: true }], data: Uint8Array.from([...u32(2), ...u64(lamports)]) }),
  transferChecked: (source, mint, dest, owner, amount, decimals, tokenProgram = PROGRAMS.token) => ({ programId: tokenProgram, keys: [{ pubkey: source, isSigner: false, isWritable: true }, { pubkey: mint, isSigner: false, isWritable: false }, { pubkey: dest, isSigner: false, isWritable: true }, { pubkey: owner, isSigner: true, isWritable: false }], data: Uint8Array.from([12, ...u64(amount), decimals]) }),
  createAtaIdempotent: (payer, ataAddr, owner, mint, tokenProgram = PROGRAMS.token) => ({ programId: PROGRAMS.ata, keys: [{ pubkey: payer, isSigner: true, isWritable: true }, { pubkey: ataAddr, isSigner: false, isWritable: true }, { pubkey: owner, isSigner: false, isWritable: false }, { pubkey: mint, isSigner: false, isWritable: false }, { pubkey: PROGRAMS.system, isSigner: false, isWritable: false }, { pubkey: tokenProgram, isSigner: false, isWritable: false }], data: Uint8Array.from([1]) }),
  memo: (text, signer) => ({ programId: PROGRAMS.memo, keys: signer ? [{ pubkey: signer, isSigner: true, isWritable: false }] : [], data: new TextEncoder().encode(text) }),
  computePrice: (microLamports) => ({ programId: PROGRAMS.computeBudget, keys: [], data: Uint8Array.from([3, ...u64(microLamports)]) }),
  computeLimit: (units) => ({ programId: PROGRAMS.computeBudget, keys: [], data: Uint8Array.from([2, ...u32(units)]) }),
};

export function compileLegacy({ feePayer, recentBlockhash, instructions }) {
  const meta = new Map();
  const touch = (k, s, w) => { const m = meta.get(k) || { s: false, w: false }; m.s ||= s; m.w ||= w; meta.set(k, m); };
  touch(feePayer, true, true);
  for (const i of instructions) { for (const k of i.keys) touch(k.pubkey, k.isSigner, k.isWritable); touch(i.programId, false, false); }
  const keys = [...meta.entries()];
  const rank = ([k, m]) => (k === feePayer ? -1 : m.s && m.w ? 0 : m.s ? 1 : m.w ? 2 : 3);
  keys.sort((a, b) => rank(a) - rank(b));
  const order = keys.map((k) => k[0]), idx = new Map(order.map((k, i) => [k, i]));
  const nSig = keys.filter(([, m]) => m.s).length, nRoSig = keys.filter(([, m]) => m.s && !m.w).length, nRoUns = keys.filter(([, m]) => !m.s && !m.w).length;
  const bytes = [nSig, nRoSig, nRoUns, ...cu16(order.length)];
  for (const k of order) bytes.push(...pk(k));
  bytes.push(...b58dec(recentBlockhash));
  bytes.push(...cu16(instructions.length));
  for (const i of instructions) {
    bytes.push(idx.get(i.programId), ...cu16(i.keys.length), ...i.keys.map((k) => idx.get(k.pubkey)), ...cu16(i.data.length), ...i.data);
  }
  return { message: Uint8Array.from(bytes), signers: order.slice(0, nSig) };
}
export function serializeTx(message, signatures) { // signatures: array of 64-byte Uint8Array (zeros for unsigned)
  return Uint8Array.from([...cu16(signatures.length), ...signatures.flatMap((s) => [...s]), ...message]);
}
export function buildTx(opts) { const { message, signers } = compileLegacy(opts); return { message, signers, tx: serializeTx(message, signers.map(() => new Uint8Array(64))) }; }

export function parseTx(raw) {
  const buf = Uint8Array.from(raw); let o = 0, n;
  [n, o] = readCu16(buf, o);
  if (n > 32) throw new Error('too many signatures');
  const sigs = []; for (let i = 0; i < n; i++) { sigs.push(buf.slice(o, o + 64)); o += 64; }
  const message = buf.slice(o);
  let m = 0, version = 'legacy';
  if (message[0] & 0x80) { version = message[0] & 0x7f; m = 1; }
  const header = { numRequiredSignatures: message[m], numReadonlySigned: message[m + 1], numReadonlyUnsigned: message[m + 2] }; m += 3;
  let nk; [nk, m] = readCu16(message, m);
  const keys = []; for (let i = 0; i < nk; i++) { keys.push(b58enc(message.slice(m, m + 32))); m += 32; }
  const recentBlockhash = b58enc(message.slice(m, m + 32)); m += 32;
  let ni; [ni, m] = readCu16(message, m);
  const instructions = [];
  for (let i = 0; i < ni; i++) {
    const p = message[m++]; let na; [na, m] = readCu16(message, m);
    const accounts = [...message.slice(m, m + na)]; m += na;
    let dl; [dl, m] = readCu16(message, m);
    instructions.push({ programIdIndex: p, accounts, data: message.slice(m, m + dl) }); m += dl;
  }
  const lookups = [];
  if (version !== 'legacy') {
    let nl; [nl, m] = readCu16(message, m);
    for (let i = 0; i < nl; i++) {
      const key = b58enc(message.slice(m, m + 32)); m += 32;
      let w, r; [w, m] = readCu16(message, m); const wi = [...message.slice(m, m + w)]; m += w;
      [r, m] = readCu16(message, m); const ri = [...message.slice(m, m + r)]; m += r;
      lookups.push({ accountKey: key, writableIndexes: wi, readonlyIndexes: ri });
    }
  }
  if (sigs.length !== header.numRequiredSignatures) throw new Error('signature count does not match the message');
  return { signatures: sigs, message, version, header, keys, recentBlockhash, instructions, lookups };
}
export const signers = (t) => t.keys.slice(0, t.header.numRequiredSignatures);
export const isZero = (s) => s.every((b) => b === 0);
export function verifySignatures(t, { requireAll = true } = {}) {
  const s = signers(t);
  for (let i = 0; i < s.length; i++) {
    if (isZero(t.signatures[i])) { if (requireAll) return false; continue; }
    if (!edVerify(pk(s[i]), t.message, t.signatures[i])) return false;
  }
  return true;
}
export function signTx(raw, kp) {
  const t = parseTx(raw), i = signers(t).indexOf(kp.address);
  if (i < 0) throw new Error('keypair is not a signer of this transaction');
  t.signatures[i] = kp.sign(t.message);
  return serializeTx(t.message, t.signatures);
}
export const txSignature = (raw) => b58enc(parseTx(raw).signatures[0]);
