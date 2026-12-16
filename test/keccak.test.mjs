import { test } from 'node:test'; import assert from 'node:assert'; import crypto from 'node:crypto';
import { sha3_256, sha3_512, shake128, shake256, shake128x } from '../lib/pq/keccak.mjs';
const h = (a, d, o) => crypto.createHash(a, o).update(d).digest('hex'), x = u => Buffer.from(u).toString('hex');
test('keccak matches node', () => {
  for (const n of [0, 1, 71, 72, 73, 135, 136, 137, 167, 168, 169, 500, 1000]) {
    const d = crypto.randomBytes(n);
    assert.equal(x(sha3_256(d)), h('sha3-256', d)); assert.equal(x(sha3_512(d)), h('sha3-512', d));
    assert.equal(x(shake128(400, d)), h('shake128', d, { outputLength: 400 })); assert.equal(x(shake256(300, d)), h('shake256', d, { outputLength: 300 }));
    const s = shake128x(d); const a = s.squeeze(100), b = s.squeeze(300);
    assert.equal(x(a) + x(b), h('shake128', d, { outputLength: 400 }));
  }
});
