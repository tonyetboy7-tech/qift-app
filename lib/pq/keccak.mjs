// Keccak-f[1600], SHA3-256, SHA3-512, SHAKE128, SHAKE256 (FIPS 202). Works in Node and browsers
const RC = [
  [0x00000001, 0x00000000], [0x00008082, 0x00000000], [0x0000808a, 0x80000000], [0x80008000, 0x80000000],
  [0x0000808b, 0x00000000], [0x80000001, 0x00000000], [0x80008081, 0x80000000], [0x00008009, 0x80000000],
  [0x0000008a, 0x00000000], [0x00000088, 0x00000000], [0x80008009, 0x00000000], [0x8000000a, 0x00000000],
  [0x8000808b, 0x00000000], [0x0000008b, 0x80000000], [0x00008089, 0x80000000], [0x00008003, 0x80000000],
  [0x00008002, 0x80000000], [0x00000080, 0x80000000], [0x0000800a, 0x00000000], [0x8000000a, 0x80000000],
  [0x80008081, 0x80000000], [0x00008080, 0x80000000], [0x80000001, 0x00000000], [0x80008008, 0x80000000],
];
// rho offsets indexed by lane x+5y
const ROT = [0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39, 41, 45, 15, 21, 8, 18, 2, 61, 56, 14];

function keccakF(s) { // s: Uint32Array(50), lane i = (lo s[2i], hi s[2i+1])
  const C = new Uint32Array(10), B = new Uint32Array(50);
  for (let r = 0; r < 24; r++) {
    for (let x = 0; x < 5; x++) {
      C[2 * x] = s[2 * x] ^ s[2 * x + 10] ^ s[2 * x + 20] ^ s[2 * x + 30] ^ s[2 * x + 40];
      C[2 * x + 1] = s[2 * x + 1] ^ s[2 * x + 11] ^ s[2 * x + 21] ^ s[2 * x + 31] ^ s[2 * x + 41];
    }
    for (let x = 0; x < 5; x++) {
      const x1 = (x + 1) % 5, x4 = (x + 4) % 5;
      const lo = C[2 * x1], hi = C[2 * x1 + 1];
      const dlo = C[2 * x4] ^ ((lo << 1) | (hi >>> 31));
      const dhi = C[2 * x4 + 1] ^ ((hi << 1) | (lo >>> 31));
      for (let y = 0; y < 25; y += 5) { s[2 * (x + y)] ^= dlo; s[2 * (x + y) + 1] ^= dhi; }
    }
    // rho + pi
    for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) {
      const i = x + 5 * y, lo = s[2 * i], hi = s[2 * i + 1], n = ROT[i];
      let rlo, rhi;
      if (n === 0) { rlo = lo; rhi = hi; }
      else if (n < 32) { rlo = (lo << n) | (hi >>> (32 - n)); rhi = (hi << n) | (lo >>> (32 - n)); }
      else if (n === 32) { rlo = hi; rhi = lo; }
      else { const m = n - 32; rlo = (hi << m) | (lo >>> (32 - m)); rhi = (lo << m) | (hi >>> (32 - m)); }
      const j = y + 5 * ((2 * x + 3 * y) % 5);
      B[2 * j] = rlo; B[2 * j + 1] = rhi;
    }
    // chi
    for (let y = 0; y < 25; y += 5) for (let x = 0; x < 5; x++) {
      const a = 2 * (y + x), b = 2 * (y + (x + 1) % 5), c = 2 * (y + (x + 2) % 5);
      s[a] = B[a] ^ (~B[b] & B[c]);
      s[a + 1] = B[a + 1] ^ (~B[b + 1] & B[c + 1]);
    }
    s[0] ^= RC[r][0]; s[1] ^= RC[r][1];
  }
}

export class Keccak {
  constructor(rate, pad) { this.rate = rate; this.pad = pad; this.s = new Uint32Array(50); this.buf = new Uint8Array(200); this.pos = 0; this.squeezing = false; }
  update(data) {
    if (this.squeezing) throw new Error('keccak: update after squeeze');
    // buf holds (state xor pending input) only for the rate part. We keep buf = pending input bytes, state separate
    for (let i = 0; i < data.length; i++) {
      this.buf[this.pos++] ^= data[i];
      if (this.pos === this.rate) { this._absorbBlock(); }
    }
    return this;
  }
  _absorbBlock() {
    const s = this.s, b = this.buf;
    for (let i = 0; i < this.rate / 4; i++) s[i] ^= b[4 * i] | (b[4 * i + 1] << 8) | (b[4 * i + 2] << 16) | (b[4 * i + 3] << 24);
    keccakF(s); b.fill(0); this.pos = 0;
  }
  _finish() {
    this.buf[this.pos] ^= this.pad; this.buf[this.rate - 1] ^= 0x80;
    this._absorbBlock(); this.squeezing = true; this._out();
  }
  _out() { const s = this.s, b = this.buf; for (let i = 0; i < 50; i++) { const v = s[i]; b[4 * i] = v; b[4 * i + 1] = v >>> 8; b[4 * i + 2] = v >>> 16; b[4 * i + 3] = v >>> 24; } this.pos = 0; }
  squeeze(n) {
    if (!this.squeezing) this._finish();
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      if (this.pos === this.rate) { keccakF(this.s); this._out(); }
      out[i] = this.buf[this.pos++];
    }
    return out;
  }
}
const cat = (parts) => { let n = 0; for (const p of parts) n += p.length; const o = new Uint8Array(n); let k = 0; for (const p of parts) { o.set(p, k); k += p.length; } return o; };
export const sha3_256 = (...p) => new Keccak(136, 0x06).update(cat(p)).squeeze(32);
export const sha3_512 = (...p) => new Keccak(72, 0x06).update(cat(p)).squeeze(64);
export const shake128 = (n, ...p) => new Keccak(168, 0x1f).update(cat(p)).squeeze(n);
export const shake256 = (n, ...p) => new Keccak(136, 0x1f).update(cat(p)).squeeze(n);
export const shake128x = (...p) => new Keccak(168, 0x1f).update(cat(p));
export const shake256x = (...p) => new Keccak(136, 0x1f).update(cat(p));
export const concat = cat;
