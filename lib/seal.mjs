// Post-quantum sealing (ML-KEM-768 + AES-256-GCM) and signed receipts (ML-DSA-65)
import crypto from 'node:crypto';
import fs from 'node:fs';
import * as kem from './pq/mlkem.mjs';
import * as dsa from './pq/mldsa.mjs';

const te = new TextEncoder();
export const hex = (b) => Buffer.from(b).toString('hex');
export const unhex = (s) => new Uint8Array(Buffer.from(s, 'hex'));
export const sha256 = (x) => crypto.createHash('sha256').update(x).digest('hex');
// stable JSON: sorted keys, no spaces. The browser uses the same function to verify
export function canon(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
  return '{' + Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
}

// the receipt signing key comes from a 32-byte seed, kept in the store (or QIFT_SIGNING_SEED)
export function serverKeyFromSeed(seedHex) {
  const seed = unhex(seedHex);
  if (seed.length !== 32) throw new Error('The receipt signing seed must be 64 hex characters');
  const k = dsa.keygen(seed);
  const fingerprint = sha256(k.publicKey).slice(0, 32);
  const sign = (obj, ctx) => hex(dsa.sign(k.secretKey, te.encode(canon(obj)), te.encode(ctx)));
  const verify = (obj, sigHex, ctx) => dsa.verify(k.publicKey, te.encode(canon(obj)), unhex(sigHex), te.encode(ctx));
  return { publicKey: hex(k.publicKey), fingerprint, sign, verify };
}
export const newSeed = () => hex(crypto.randomBytes(32));
// older installs kept the seed in data/server-key.json
export function legacySeed(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')).mldsaSeed || null; } catch { return null; } }

export function vaultFingerprint(ekBytes) { return sha256(ekBytes).slice(0, 32); }
export function checkVaultKey(ekB64) {
  const ek = new Uint8Array(Buffer.from(String(ekB64 || ''), 'base64'));
  if (!kem.checkEk(ek)) throw new Error('That vault key is not a valid ML-KEM-768 public key');
  return ek;
}
// seal a JSON secret to the buyer's ML-KEM key. The browser opens it with decapsulate + HKDF + AES-GCM
export function sealTo(ekBytes, orderId, secret) {
  const { sharedSecret, cipherText } = kem.encapsulate(ekBytes);
  const key = Buffer.from(crypto.hkdfSync('sha256', Buffer.from(sharedSecret), Buffer.from(orderId), Buffer.from('qift-seal-v1'), 32));
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(orderId));
  const ct = Buffer.concat([c.update(JSON.stringify(secret)), c.final(), c.getAuthTag()]);
  return { kemCt: Buffer.from(cipherText).toString('base64'), iv: iv.toString('base64'), ct: ct.toString('base64'), alg: 'ML-KEM-768+HKDF-SHA256+AES-256-GCM' };
}
