// ML-KEM-768 (FIPS 203), no dependencies, works in Node and browsers
import { sha3_256, sha3_512, shake256, shake128x, concat } from './keccak.mjs';

const N = 256, Q = 3329, K = 3, ETA1 = 2, ETA2 = 2, DU = 10, DV = 4;
const br7 = (x) => { let r = 0; for (let i = 0; i < 7; i++) { r = (r << 1) | (x & 1); x >>= 1; } return r; };
const powmod = (b, e) => { let r = 1; b %= Q; while (e > 0) { if (e & 1) r = (r * b) % Q; b = (b * b) % Q; e >>= 1; } return r; };
const ZETAS = Array.from({ length: 128 }, (_, i) => powmod(17, br7(i)));
const GAMMAS = Array.from({ length: 128 }, (_, i) => powmod(17, 2 * br7(i) + 1));
const md = (x) => ((x % Q) + Q) % Q;

function ntt(f) {
  f = Int32Array.from(f); let k = 1;
  for (let len = 128; len >= 2; len >>= 1) for (let st = 0; st < 256; st += 2 * len) {
    const z = ZETAS[k++];
    for (let j = st; j < st + len; j++) { const t = (z * f[j + len]) % Q; f[j + len] = md(f[j] - t); f[j] = (f[j] + t) % Q; }
  }
  return f;
}
function intt(f) {
  f = Int32Array.from(f); let k = 127;
  for (let len = 2; len <= 128; len <<= 1) for (let st = 0; st < 256; st += 2 * len) {
    const z = ZETAS[k--];
    for (let j = st; j < st + len; j++) { const t = f[j]; f[j] = (t + f[j + len]) % Q; f[j + len] = (z * md(f[j + len] - t)) % Q; }
  }
  for (let i = 0; i < 256; i++) f[i] = (f[i] * 3303) % Q;
  return f;
}
function mulNTT(f, g) {
  const h = new Int32Array(256);
  for (let i = 0; i < 128; i++) {
    const a0 = f[2 * i], a1 = f[2 * i + 1], b0 = g[2 * i], b1 = g[2 * i + 1];
    h[2 * i] = (a0 * b0 + ((a1 * b1) % Q) * GAMMAS[i]) % Q;
    h[2 * i + 1] = (a0 * b1 + a1 * b0) % Q;
  }
  return h;
}
const add = (a, b) => { const r = new Int32Array(256); for (let i = 0; i < 256; i++) r[i] = (a[i] + b[i]) % Q; return r; };
const sub = (a, b) => { const r = new Int32Array(256); for (let i = 0; i < 256; i++) r[i] = md(a[i] - b[i]); return r; };

function sampleNTT(seed34) {
  const x = shake128x(seed34), a = new Int32Array(256); let j = 0;
  while (j < 256) {
    const c = x.squeeze(3), d1 = c[0] + 256 * (c[1] & 15), d2 = (c[1] >> 4) + 16 * c[2];
    if (d1 < Q) a[j++] = d1;
    if (d2 < Q && j < 256) a[j++] = d2;
  }
  return a;
}
function cbd(B, eta) {
  const f = new Int32Array(256), bit = (i) => (B[i >> 3] >> (i & 7)) & 1;
  for (let i = 0; i < 256; i++) {
    let x = 0, y = 0;
    for (let j = 0; j < eta; j++) { x += bit(2 * i * eta + j); y += bit(2 * i * eta + eta + j); }
    f[i] = md(x - y);
  }
  return f;
}
const prf = (eta, s, n) => shake256(64 * eta, s, Uint8Array.of(n));

function byteEncode(F, d) {
  const out = new Uint8Array(32 * d); let bitpos = 0;
  for (let i = 0; i < 256; i++) { let a = F[i]; for (let j = 0; j < d; j++) { out[bitpos >> 3] |= (a & 1) << (bitpos & 7); a >>= 1; bitpos++; } }
  return out;
}
function byteDecode(B, d) {
  const F = new Int32Array(256), m = d < 12 ? 1 << d : Q; let bitpos = 0;
  for (let i = 0; i < 256; i++) { let a = 0; for (let j = 0; j < d; j++) { a |= ((B[bitpos >> 3] >> (bitpos & 7)) & 1) << j; bitpos++; } F[i] = a % m; }
  return F;
}
// round(2^d * x / q) mod 2^d with integer math
const compress = (x, d) => Math.floor(((x << d) + (Q >> 1)) / Q) & ((1 << d) - 1);
const decompress = (y, d) => Math.floor((y * Q + (1 << (d - 1))) / (1 << d));
const mapP = (p, fn) => Int32Array.from(p, fn);

function genA(rho) {
  const A = [];
  for (let i = 0; i < K; i++) { A.push([]); for (let j = 0; j < K; j++) A[i].push(sampleNTT(concat([rho, Uint8Array.of(j, i)]))); }
  return A;
}
function pkeKeyGen(d) {
  const g = sha3_512(d, Uint8Array.of(K)), rho = g.slice(0, 32), sigma = g.slice(32);
  const A = genA(rho); let n = 0;
  const s = [], e = [];
  for (let i = 0; i < K; i++) s.push(ntt(cbd(prf(ETA1, sigma, n++), ETA1)));
  for (let i = 0; i < K; i++) e.push(ntt(cbd(prf(ETA1, sigma, n++), ETA1)));
  const t = [];
  for (let i = 0; i < K; i++) { let acc = e[i]; for (let j = 0; j < K; j++) acc = add(acc, mulNTT(A[i][j], s[j])); t.push(acc); }
  const ek = concat([...t.map((p) => byteEncode(p, 12)), rho]);
  const dk = concat(s.map((p) => byteEncode(p, 12)));
  return { ek, dk };
}
function pkeEncrypt(ek, m, r) {
  const t = []; for (let i = 0; i < K; i++) t.push(byteDecode(ek.subarray(384 * i, 384 * (i + 1)), 12));
  const rho = ek.subarray(384 * K, 384 * K + 32), A = genA(rho); let n = 0;
  const y = [], e1 = [];
  for (let i = 0; i < K; i++) y.push(ntt(cbd(prf(ETA1, r, n++), ETA1)));
  for (let i = 0; i < K; i++) e1.push(cbd(prf(ETA2, r, n++), ETA2));
  const e2 = cbd(prf(ETA2, r, n), ETA2);
  const u = [];
  for (let i = 0; i < K; i++) { let acc = new Int32Array(256); for (let j = 0; j < K; j++) acc = add(acc, mulNTT(A[j][i], y[j])); u.push(add(intt(acc), e1[i])); }
  const mu = mapP(byteDecode(m, 1), (b) => decompress(b, 1));
  let v = new Int32Array(256); for (let i = 0; i < K; i++) v = add(v, mulNTT(t[i], y[i]));
  v = add(add(intt(v), e2), mu);
  const c1 = concat(u.map((p) => byteEncode(mapP(p, (x) => compress(x, DU)), DU)));
  const c2 = byteEncode(mapP(v, (x) => compress(x, DV)), DV);
  return concat([c1, c2]);
}
function pkeDecrypt(dk, c) {
  const u = []; for (let i = 0; i < K; i++) u.push(mapP(byteDecode(c.subarray(32 * DU * i, 32 * DU * (i + 1)), DU), (x) => decompress(x, DU)));
  const v = mapP(byteDecode(c.subarray(32 * DU * K), DV), (x) => decompress(x, DV));
  let acc = new Int32Array(256);
  for (let i = 0; i < K; i++) acc = add(acc, mulNTT(byteDecode(dk.subarray(384 * i, 384 * (i + 1)), 12), ntt(u[i])));
  const w = sub(v, intt(acc));
  return byteEncode(mapP(w, (x) => compress(x, 1)), 1);
}

const rand = (n) => { const b = new Uint8Array(n); globalThis.crypto.getRandomValues(b); return b; };
export const EK_BYTES = 1184, DK_BYTES = 2400, CT_BYTES = 1088;

// seed: 64 bytes (d || z), the FIPS 203 seed format
export function keygen(seed = rand(64)) {
  if (seed.length !== 64) throw new Error('ML-KEM seed must be 64 bytes');
  const d = seed.subarray(0, 32), z = seed.subarray(32, 64);
  const { ek, dk: dkp } = pkeKeyGen(d);
  return { publicKey: ek, secretKey: concat([dkp, ek, sha3_256(ek), z]) };
}
export function checkEk(ek) {
  if (!(ek instanceof Uint8Array) || ek.length !== EK_BYTES) return false;
  for (let i = 0; i < K; i++) { const s = ek.subarray(384 * i, 384 * (i + 1)); const p = byteDecode(s, 12); const re = byteEncode(p, 12); for (let j = 0; j < 384; j++) if (re[j] !== s[j]) return false; }
  return true;
}
export function encapsulate(ek, m = rand(32)) {
  if (!checkEk(ek)) throw new Error('invalid ML-KEM public key');
  const g = sha3_512(m, sha3_256(ek)), Kk = g.slice(0, 32), r = g.slice(32);
  return { sharedSecret: Kk, cipherText: pkeEncrypt(ek, m, r) };
}
export function decapsulate(dk, c) {
  if (dk.length !== DK_BYTES || c.length !== CT_BYTES) throw new Error('invalid ML-KEM input sizes');
  const dkp = dk.subarray(0, 384 * K), ekp = dk.subarray(384 * K, 768 * K + 32), h = dk.subarray(768 * K + 32, 768 * K + 64), z = dk.subarray(768 * K + 64);
  const m2 = pkeDecrypt(dkp, c), g = sha3_512(m2, h), K2 = g.slice(0, 32), r2 = g.slice(32);
  const Kbar = shake256(32, z, c), c2 = pkeEncrypt(ekp, m2, r2);
  let diff = 0; for (let i = 0; i < c.length; i++) diff |= c[i] ^ c2[i];
  return diff === 0 ? K2 : Kbar;
}
