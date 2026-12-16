import { test } from 'node:test'; import assert from 'node:assert'; import { execFileSync } from 'node:child_process'; import crypto from 'node:crypto';
import * as kem from '../lib/pq/mlkem.mjs';
let HAVE = true; try { execFileSync('python3', ['-c', 'from cryptography.hazmat.primitives.asymmetric import mlkem, mldsa'], { stdio: 'ignore' }); } catch { HAVE = false; }
const py = (cmd, a) => JSON.parse(execFileSync('python3', ['test/pq_oracle.py', cmd], { input: JSON.stringify(a) }).toString());
const hx = u => Buffer.from(u).toString('hex'), un = s => new Uint8Array(Buffer.from(s, 'hex'));
test('ML-KEM-768 interop with OpenSSL', { skip: HAVE ? false : 'needs python3 with cryptography 45+ to compare against OpenSSL' }, () => {
  for (let i = 0; i < 4; i++) {
    const seed = new Uint8Array(crypto.randomBytes(64)), k = kem.keygen(seed);
    assert.equal(hx(k.publicKey), py('kem_keygen', { seed: hx(seed) }).ek, 'same public key from seed');
    const e = kem.encapsulate(k.publicKey);
    assert.equal(py('kem_decaps', { seed: hx(seed), ct: hx(e.cipherText) }).ss, hx(e.sharedSecret), 'python decaps our ct');
    const p = py('kem_encaps', { ek: hx(k.publicKey) });
    assert.equal(hx(kem.decapsulate(k.secretKey, un(p.ct))), p.ss, 'we decaps python ct');
    const bad = un(p.ct); bad[5] ^= 1; assert.notEqual(hx(kem.decapsulate(k.secretKey, bad)), p.ss, 'tampered ct rejected implicitly');
    assert.equal(py('kem_decaps', { seed: hx(seed), ct: hx(bad) }).ss, hx(kem.decapsulate(k.secretKey, bad)), 'implicit rejection value matches');
  }
});
