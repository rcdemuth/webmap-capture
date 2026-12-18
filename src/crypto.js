'use strict';
/**
 * Symmetric encryption shared with the portal (Apps Script), which has HMAC but no AES.
 * Format: "v1." + base64(nonce[16] || ciphertext || tag[32])
 *   encKey = HMAC-SHA256(key, "enc"), macKey = HMAC-SHA256(key, "mac")
 *   keystream block i = HMAC-SHA512(encKey, nonce || uint32be(i)), XORed with the plaintext
 *   tag = HMAC-SHA256(macKey, nonce || ciphertext)   (encrypt-then-MAC)
 * key: the WEBMAP_KEY secret, used as the UTF-8 string it is stored as.
 */
const crypto = require('crypto');

const hmac = (alg, key, data) => crypto.createHmac(alg, key).update(data).digest();

function keys(secret) {
  if (!secret || String(secret).length < 32) throw new Error('WEBMAP_KEY is missing or shorter than 32 characters.');
  const k = Buffer.from(String(secret), 'utf8');
  return { enc: hmac('sha256', k, 'enc'), mac: hmac('sha256', k, 'mac') };
}

function xorStream(encKey, nonce, data) {
  const out = Buffer.alloc(data.length);
  const ctr = Buffer.alloc(4);
  for (let i = 0, off = 0; off < data.length; i++, off += 64) {
    ctr.writeUInt32BE(i, 0);
    const block = hmac('sha512', encKey, Buffer.concat([nonce, ctr]));
    for (let j = 0; j < 64 && off + j < data.length; j++) out[off + j] = data[off + j] ^ block[j];
  }
  return out;
}

function encrypt(secret, plain) {
  const k = keys(secret);
  const nonce = crypto.randomBytes(16);
  const ct = xorStream(k.enc, nonce, Buffer.isBuffer(plain) ? plain : Buffer.from(plain, 'utf8'));
  const tag = hmac('sha256', k.mac, Buffer.concat([nonce, ct]));
  return 'v1.' + Buffer.concat([nonce, ct, tag]).toString('base64');
}

function decrypt(secret, text) {
  const s = String(text || '').trim();
  if (!s.startsWith('v1.')) throw new Error('Unknown encrypted format.');
  const raw = Buffer.from(s.slice(3), 'base64');
  if (raw.length < 48) throw new Error('Encrypted data is too short.');
  const k = keys(secret);
  const nonce = raw.subarray(0, 16), ct = raw.subarray(16, raw.length - 32), tag = raw.subarray(raw.length - 32);
  const want = hmac('sha256', k.mac, Buffer.concat([nonce, ct]));
  if (!crypto.timingSafeEqual(tag, want)) throw new Error('Encrypted data failed its integrity check (wrong key or altered).');
  return xorStream(k.enc, nonce, ct);
}

module.exports = { encrypt, decrypt };
