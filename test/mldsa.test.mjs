import { test } from 'node:test'; import assert from 'node:assert'; import { execFileSync } from 'node:child_process'; import crypto from 'node:crypto';
import * as dsa from '../lib/pq/mldsa.mjs';
let HAVE = true; try { execFileSync('python3', ['-c', 'from cryptography.hazmat.primitives.asymmetric import mlkem, mldsa'], { stdio: 'ignore' }); } catch { HAVE = false; }
const py = (cmd, a) => JSON.parse(execFileSync('python3', ['test/pq_oracle.py', cmd], { input: JSON.stringify(a) }).toString());
const hx = u => Buffer.from(u).toString('hex'), un = s => new Uint8Array(Buffer.from(s, 'hex'));
test('ML-DSA-65 interop with OpenSSL', { skip: HAVE ? false : 'needs python3 with cryptography 45+ to compare against OpenSSL' }, () => {
  for (let i = 0; i < 3; i++) {
    const seed = new Uint8Array(crypto.randomBytes(32)), k = dsa.keygen(seed);
    assert.equal(hx(k.publicKey), py('dsa_keygen', { seed: hx(seed) }).pk, 'same public key');
    const msg = new Uint8Array(crypto.randomBytes(50 + i * 300));
    const s = dsa.sign(k.secretKey, msg);
    assert.equal(s.length, dsa.SIG_BYTES);
    assert.ok(py('dsa_verify', { pk: hx(k.publicKey), sig: hx(s), msg: hx(msg) }).ok, 'python verifies ours');
    const ps = un(py('dsa_sign', { seed: hx(seed), msg: hx(msg) }).sig);
    assert.ok(dsa.verify(k.publicKey, msg, ps), 'we verify python');
    const bad = ps.slice(); bad[100] ^= 4; assert.ok(!dsa.verify(k.publicKey, msg, bad), 'tampered sig fails');
    const m2 = msg.slice(); m2[0] ^= 1; assert.ok(!dsa.verify(k.publicKey, m2, ps), 'tampered msg fails');
  }
});
