'use strict';
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const { encKey, SCRYPT } = require('./config');

const scrypt = promisify(crypto.scrypt);

const newId = () => crypto.randomUUID();
const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');
function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/* Passwords: scrypt (OWASP parameters N=2^17, r=8, p=1 by default) */
async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const { N, r, p } = SCRYPT;
  const key = await scrypt(pw.normalize('NFKC'), salt, 64, { N, r, p, maxmem: 256 * 1024 * 1024 });
  return `scrypt$${N}$${r}$${p}$${salt.toString('base64')}$${key.toString('base64')}`;
}
async function verifyPassword(pw, stored) {
  const [alg, N, r, p, salt, hash] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const key = await scrypt(pw.normalize('NFKC'), Buffer.from(salt, 'base64'), 64, { N: +N, r: +r, p: +p, maxmem: 256 * 1024 * 1024 });
  return crypto.timingSafeEqual(key, Buffer.from(hash, 'base64'));
}
// Used when the email does not exist, so login timing does not reveal which accounts exist.
let dummyHash = null;
async function dummyVerify(pw) { if (!dummyHash) dummyHash = await hashPassword('dummy-password-for-timing'); await verifyPassword(pw, dummyHash); return false; }

/* AES-256-GCM for secrets at rest */
function encrypt(plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', encKey, iv, { authTagLength: 16 });
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), ct.toString('base64')].join('.');
}
function decrypt(blob) {
  const [v, iv, tag, ct] = String(blob).split('.');
  if (v !== 'v1') throw new Error('Unknown ciphertext version');
  const tagBuf = Buffer.from(tag, 'base64');
  if (tagBuf.length !== 16) throw new Error('Invalid authentication tag');
  // Pin the tag length so a truncated tag can never be accepted.
  const d = crypto.createDecipheriv('aes-256-gcm', encKey, Buffer.from(iv, 'base64'), { authTagLength: 16 });
  d.setAuthTag(tagBuf);
  return Buffer.concat([d.update(Buffer.from(ct, 'base64')), d.final()]).toString('utf8');
}

/* TOTP (RFC 6238, SHA-1, 30 s, 6 digits) */
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Encode(buf) {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) { value = (value << 8) | byte; bits += 8; while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
function base32Decode(s) {
  const clean = s.replace(/=+$/, '').replace(/\s/g, '').toUpperCase();
  let bits = 0, value = 0; const out = [];
  for (const ch of clean) { const i = B32.indexOf(ch); if (i < 0) throw new Error('bad base32'); value = (value << 5) | i; bits += 5; if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; } }
  return Buffer.from(out);
}
const newTotpSecret = () => base32Encode(crypto.randomBytes(20));
function totpAt(secret, counter) {
  const buf = Buffer.alloc(8); buf.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', base32Decode(secret)).update(buf).digest();
  const o = h[h.length - 1] & 15;
  const code = ((h.readUInt32BE(o) & 0x7fffffff) % 1e6).toString().padStart(6, '0');
  return code;
}
// Accepts the current step and one step either side for clock drift. Returns the matched counter or -1.
function verifyTotp(secret, code, now = Date.now()) {
  if (!/^\d{6}$/.test(String(code || ''))) return -1;
  const step = Math.floor(now / 30000);
  for (const d of [0, -1, 1]) if (safeEqual(totpAt(secret, step + d), code)) return step + d;
  return -1;
}
const newRecoveryCodes = () => Array.from({ length: 10 }, () => crypto.randomBytes(5).toString('hex').replace(/(.{5})/, '$1-'));

module.exports = { newId, randomToken, sha256, safeEqual, hashPassword, verifyPassword, dummyVerify, encrypt, decrypt, newTotpSecret, totpAt, verifyTotp, newRecoveryCodes };
