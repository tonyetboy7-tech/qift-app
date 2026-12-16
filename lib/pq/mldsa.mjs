// ML-DSA-65 (FIPS 204), pure signatures with an optional context, no dependencies
import { shake256, shake128x, shake256x, concat } from './keccak.mjs';

const Q = 8380417, D = 13, TAU = 49, CT = 48, G1 = 1 << 19, G2 = (Q - 1) / 32, KK = 6, L = 5, ETA = 4, BETA = TAU * ETA, OMEGA = 55;
export const PK_BYTES = 32 + 320 * KK, SIG_BYTES = CT + L * 640 + OMEGA + KK;
const md = (x) => { x %= Q; return x < 0 ? x + Q : x; };
const mul = (a, b) => { // exact (a*b) mod q for a,b in [0,q)
  const hi = Math.floor(a / 65536), lo = a % 65536; return md(((hi * b) % Q) * 65536 + lo * b);
};
const br8 = (x) => { let r = 0; for (let i = 0; i < 8; i++) { r = (r << 1) | (x & 1); x >>= 1; } return r; };
const ZETAS = (() => { const z = new Array(256); let p = [1]; for (let i = 1; i < 256; i++) p[i] = mul(p[i - 1], 1753); for (let k = 0; k < 256; k++) z[k] = p[br8(k)]; return z; })();

function ntt(w) {
  w = Int32Array.from(w, md); let m = 0;
  for (let len = 128; len >= 1; len >>= 1) for (let st = 0; st < 256; st += 2 * len) {
    const z = ZETAS[++m];
    for (let j = st; j < st + len; j++) { const t = mul(z, w[j + len]); w[j + len] = md(w[j] - t); w[j] = md(w[j] + t); }
  }
  return w;
}
function intt(w) {
  w = Int32Array.from(w, md); let m = 256;
  for (let len = 1; len < 256; len <<= 1) for (let st = 0; st < 256; st += 2 * len) {
    const z = Q - ZETAS[--m];
    for (let j = st; j < st + len; j++) { const t = w[j]; w[j] = md(t + w[j + len]); w[j + len] = mul(z, md(t - w[j + len])); }
  }
  for (let i = 0; i < 256; i++) w[i] = mul(w[i], 8347681);
  return w;
}
const pmul = (a, b) => Int32Array.from(a, (x, i) => mul(x, b[i]));
const padd = (a, b) => Int32Array.from(a, (x, i) => md(x + b[i]));
const psub = (a, b) => Int32Array.from(a, (x, i) => md(x - b[i]));
const modpm = (r, a) => { r = ((r % a) + a) % a; return r > a / 2 ? r - a : r; }; // centered, (-a/2, a/2]
const cinf = (x) => { x = md(x); return x > (Q - 1) / 2 ? Q - x : x; }; // |x mod± q|
const norm = (vec) => { let m = 0; for (const p of vec) for (const x of p) { const a = cinf(x); if (a > m) m = a; } return m; };

function rejNTT(seed) {
  const x = shake128x(seed), a = new Int32Array(256); let j = 0;
  while (j < 256) { const b = x.squeeze(3), z = ((b[2] & 127) << 16) | (b[1] << 8) | b[0]; if (z < Q) a[j++] = z; }
  return a;
}
function rejBounded(seed) {
  const x = shake256x(seed), a = new Int32Array(256); let j = 0;
  const half = (b) => (b < 9 ? 4 - b : null);
  while (j < 256) {
    const z = x.squeeze(1)[0], c0 = half(z & 15), c1 = half(z >> 4);
    if (c0 !== null) a[j++] = md(c0);
    if (c1 !== null && j < 256) a[j++] = md(c1);
  }
  return a;
}
const expandA = (rho) => Array.from({ length: KK }, (_, r) => Array.from({ length: L }, (_, s) => rejNTT(concat([rho, Uint8Array.of(s, r)]))));
function expandS(rhoP) {
  const s1 = [], s2 = [];
  for (let r = 0; r < L; r++) s1.push(rejBounded(concat([rhoP, Uint8Array.of(r & 255, r >> 8)])));
  for (let r = 0; r < KK; r++) s2.push(rejBounded(concat([rhoP, Uint8Array.of((r + L) & 255, (r + L) >> 8)])));
  return [s1, s2];
}
// bit packing, little-endian bits
function pack(vals, bits) {
  const out = new Uint8Array((vals.length * bits) >> 3); let pos = 0;
  for (const v0 of vals) { let v = v0; for (let j = 0; j < bits; j++) { out[pos >> 3] |= (v & 1) << (pos & 7); v >>>= 1; pos++; } }
  return out;
}
function unpack(bytes, bits, count = 256) {
  const out = new Int32Array(count); let pos = 0;
  for (let i = 0; i < count; i++) { let v = 0; for (let j = 0; j < bits; j++) { v |= ((bytes[pos >> 3] >> (pos & 7)) & 1) << j; pos++; } out[i] = v; }
  return out;
}
const bitPack = (w, a, b, bits) => pack(Array.from(w, (x) => b - modpm(x, Q)), bits);
const bitUnpack = (bytes, a, b, bits) => Int32Array.from(unpack(bytes, bits), (v) => md(b - v));

function expandMask(rho2, kappa) {
  return Array.from({ length: L }, (_, r) => { const k = kappa + r; return bitUnpack(shake256(640, rho2, Uint8Array.of(k & 255, k >> 8)), G1 - 1, G1, 20); });
}
function sampleInBall(seed) {
  const x = shake256x(seed), s = x.squeeze(8), c = new Int32Array(256);
  for (let i = 256 - TAU; i < 256; i++) {
    let j; do { j = x.squeeze(1)[0]; } while (j > i);
    c[i] = c[j]; const bitIdx = i + TAU - 256; c[j] = ((s[bitIdx >> 3] >> (bitIdx & 7)) & 1) ? Q - 1 : 1;
  }
  return c;
}
function power2round(r) { const rp = md(r), r0 = modpm(rp, 1 << D); return [(rp - r0) >> D, r0]; }
function decompose(r) {
  const rp = md(r); let r0 = modpm(rp, 2 * G2), r1;
  if (rp - r0 === Q - 1) { r1 = 0; r0 = r0 - 1; } else r1 = (rp - r0) / (2 * G2);
  return [r1, r0];
}
const highBits = (r) => decompose(r)[0], lowBits = (r) => decompose(r)[1];
function useHint(h, r) {
  const m = (Q - 1) / (2 * G2), [r1, r0] = decompose(r);
  if (h && r0 > 0) return (r1 + 1) % m;
  if (h && r0 <= 0) return (r1 - 1 + m) % m;
  return r1;
}
const w1Encode = (w1) => concat(w1.map((p) => pack(p, 4)));
const matVec = (A, v) => A.map((row) => { let acc = new Int32Array(256); for (let j = 0; j < L; j++) acc = padd(acc, pmul(row[j], v[j])); return acc; });

function pkEncode(rho, t1) { return concat([rho, ...t1.map((p) => pack(p, 10))]); }
function pkDecode(pk) { return [pk.subarray(0, 32), Array.from({ length: KK }, (_, i) => unpack(pk.subarray(32 + 320 * i, 32 + 320 * (i + 1)), 10))]; }
function skEncode(rho, Kk, tr, s1, s2, t0) {
  return concat([rho, Kk, tr, ...s1.map((p) => bitPack(p, ETA, ETA, 4)), ...s2.map((p) => bitPack(p, ETA, ETA, 4)), ...t0.map((p) => bitPack(p, 4095, 4096, 13))]);
}
function skDecode(sk) {
  let o = 128; const rho = sk.subarray(0, 32), Kk = sk.subarray(32, 64), tr = sk.subarray(64, 128);
  const s1 = [], s2 = [], t0 = [];
  for (let i = 0; i < L; i++) { s1.push(bitUnpack(sk.subarray(o, o + 128), ETA, ETA, 4)); o += 128; }
  for (let i = 0; i < KK; i++) { s2.push(bitUnpack(sk.subarray(o, o + 128), ETA, ETA, 4)); o += 128; }
  for (let i = 0; i < KK; i++) { t0.push(bitUnpack(sk.subarray(o, o + 416), 4095, 4096, 13)); o += 416; }
  return { rho, Kk, tr, s1, s2, t0 };
}
function sigEncode(ct, z, h) {
  const y = new Uint8Array(OMEGA + KK); let idx = 0;
  for (let i = 0; i < KK; i++) { for (let j = 0; j < 256; j++) if (h[i][j]) y[idx++] = j; y[OMEGA + i] = idx; }
  return concat([ct, ...z.map((p) => bitPack(p, G1 - 1, G1, 20)), y]);
}
function sigDecode(sig) {
  const ct = sig.subarray(0, CT), z = [];
  for (let i = 0; i < L; i++) z.push(bitUnpack(sig.subarray(CT + 640 * i, CT + 640 * (i + 1)), G1 - 1, G1, 20));
  const y = sig.subarray(CT + 640 * L), h = Array.from({ length: KK }, () => new Uint8Array(256)); let idx = 0;
  for (let i = 0; i < KK; i++) {
    if (y[OMEGA + i] < idx || y[OMEGA + i] > OMEGA) return null;
    const first = idx;
    while (idx < y[OMEGA + i]) { if (idx > first && y[idx - 1] >= y[idx]) return null; h[i][y[idx]] = 1; idx++; }
  }
  for (let i = idx; i < OMEGA; i++) if (y[i] !== 0) return null;
  return { ct, z, h };
}

const rand = (n) => { const b = new Uint8Array(n); globalThis.crypto.getRandomValues(b); return b; };

export function keygen(xi = rand(32)) {
  if (xi.length !== 32) throw new Error('ML-DSA seed must be 32 bytes');
  const e = shake256(128, xi, Uint8Array.of(KK, L)), rho = e.subarray(0, 32), rhoP = e.subarray(32, 96), Kk = e.subarray(96, 128);
  const A = expandA(rho), [s1, s2] = expandS(rhoP);
  const t = matVec(A, s1.map(ntt)).map((p, i) => padd(intt(p), s2[i]));
  const t1 = [], t0 = [];
  for (const p of t) { const a = new Int32Array(256), b = new Int32Array(256); for (let j = 0; j < 256; j++) { const [x, y] = power2round(p[j]); a[j] = x; b[j] = md(y); } t1.push(a); t0.push(b); }
  const publicKey = pkEncode(rho, t1), tr = shake256(64, publicKey);
  return { publicKey, secretKey: skEncode(rho, Kk, tr, s1, s2, t0) };
}
const msgPrime = (msg, ctx) => { if (ctx.length > 255) throw new Error('context too long'); return concat([Uint8Array.of(0, ctx.length), ctx, msg]); };

export function sign(sk, msg, ctx = new Uint8Array(0), rnd = rand(32)) {
  const { rho, Kk, tr, s1, s2, t0 } = skDecode(sk);
  const s1h = s1.map(ntt), s2h = s2.map(ntt), t0h = t0.map(ntt), A = expandA(rho);
  const mu = shake256(64, tr, msgPrime(msg, ctx)), rho2 = shake256(64, Kk, rnd, mu);
  for (let kappa = 0; kappa < 1 << 16; kappa += L) {
    const y = expandMask(rho2, kappa), w = matVec(A, y.map(ntt)).map(intt);
    const w1 = w.map((p) => Int32Array.from(p, highBits));
    const ct = shake256(CT, mu, w1Encode(w1)), ch = ntt(sampleInBall(ct));
    const cs1 = s1h.map((p) => intt(pmul(ch, p))), cs2 = s2h.map((p) => intt(pmul(ch, p)));
    const z = y.map((p, i) => padd(p, cs1[i]));
    const wcs2 = w.map((p, i) => psub(p, cs2[i]));
    if (norm(z) >= G1 - BETA) continue;
    let r0m = 0; for (const p of wcs2) for (const x of p) { const a = Math.abs(lowBits(x)); if (a > r0m) r0m = a; }
    if (r0m >= G2 - BETA) continue;
    const ct0 = t0h.map((p) => intt(pmul(ch, p)));
    if (norm(ct0) >= G2) continue;
    const h = []; let ones = 0;
    for (let i = 0; i < KK; i++) {
      const hi = new Uint8Array(256);
      for (let j = 0; j < 256; j++) { const r = md(wcs2[i][j] + ct0[i][j]); const bit = highBits(r) !== highBits(md(r - ct0[i][j])) ? 1 : 0; hi[j] = bit; ones += bit; }
      h.push(hi);
    }
    if (ones > OMEGA) continue;
    return sigEncode(ct, z, h);
  }
  throw new Error('ML-DSA signing failed');
}

export function verify(pk, msg, sig, ctx = new Uint8Array(0)) {
  try {
    if (pk.length !== PK_BYTES || sig.length !== SIG_BYTES) return false;
    const [rho, t1] = pkDecode(pk), dec = sigDecode(sig);
    if (!dec) return false;
    const { ct, z, h } = dec;
    if (norm(z) >= G1 - BETA) return false;
    const A = expandA(rho), tr = shake256(64, pk), mu = shake256(64, tr, msgPrime(msg, ctx));
    const ch = ntt(sampleInBall(ct));
    const az = matVec(A, z.map(ntt));
    const w = az.map((p, i) => intt(psub(p, pmul(ch, ntt(Int32Array.from(t1[i], (x) => x * (1 << D)))))));
    const w1 = w.map((p, i) => Int32Array.from(p, (x, j) => useHint(h[i][j], x)));
    const ct2 = shake256(CT, mu, w1Encode(w1));
    let diff = 0; for (let i = 0; i < CT; i++) diff |= ct[i] ^ ct2[i];
    return diff === 0;
  } catch { return false; }
}
