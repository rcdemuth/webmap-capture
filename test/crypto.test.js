'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { encrypt, decrypt } = require('../src/crypto');
const KEY = 'test-key-0123456789abcdef0123456789abcdef';

test('round trip, text and binary, across block boundaries', () => {
  for (const n of [0, 1, 63, 64, 65, 1000, 200000]) {
    const data = Buffer.alloc(n, 7).map((_, i) => (i * 31) & 255);
    assert.deepStrictEqual(decrypt(KEY, encrypt(KEY, data)), Buffer.from(data));
  }
  assert.strictEqual(decrypt(KEY, encrypt(KEY, '{"a":1}')).toString(), '{"a":1}');
});

test('fresh nonce each time; wrong key and tampering are refused', () => {
  const a = encrypt(KEY, 'same'), b = encrypt(KEY, 'same');
  assert.notStrictEqual(a, b);
  assert.throws(() => decrypt(KEY + 'x', a), /integrity/);
  const raw = Buffer.from(a.slice(3), 'base64'); raw[20] ^= 1;
  assert.throws(() => decrypt(KEY, 'v1.' + raw.toString('base64')), /integrity/);
  assert.throws(() => encrypt('short', 'x'), /WEBMAP_KEY/);
});
