// Time-based one-time passwords (TOTP, RFC 6238): the 6-digit codes shown by
// Google Authenticator, Microsoft Authenticator, Authy, etc.
// Built only on Node's crypto module, so no extra library is needed.
//
// How it works: the server and the phone share a secret key. Every 30 seconds,
// both compute HMAC-SHA1(secret, current 30-second step) and turn it into a
// 6-digit number. If the user's code matches the server's, they have the phone.

const crypto = require('node:crypto');

const STEP_SECONDS = 30;
const DIGITS = 6;
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

// Authenticator apps expect the secret in base32 (letters A–Z and digits 2–7).
function base32Encode(buffer) {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return output;
}

function base32Decode(text) {
  const clean = String(text).toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const char of clean) {
    const index = BASE32_ALPHABET.indexOf(char);
    if (index === -1) throw new Error('Invalid base32 character');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function generateSecret() {
  return base32Encode(crypto.randomBytes(20)); // 160-bit secret, as RFC 4226 recommends
}

// HOTP (RFC 4226): the 6-digit code for one counter value.
function hotp(secret, counter) {
  const counterBuffer = Buffer.alloc(8);
  counterBuffer.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac('sha1', base32Decode(secret)).update(counterBuffer).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const number = (hmac.readUInt32BE(offset) & 0x7fffffff) % 10 ** DIGITS;
  return String(number).padStart(DIGITS, '0');
}

function currentStep(now = Date.now()) {
  return Math.floor(now / 1000 / STEP_SECONDS);
}

function totp(secret, now = Date.now()) {
  return hotp(secret, currentStep(now));
}

// Checks a code, allowing one step of clock drift either way (±30 seconds).
// Returns the matching step number, or null. `lastUsedStep` blocks replaying a
// code that was already used.
function verifyTotp(secret, code, { now = Date.now(), window = 1, lastUsedStep = -1 } = {}) {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return null;
  const step = currentStep(now);
  for (let offset = -window; offset <= window; offset++) {
    const candidate = step + offset;
    if (candidate <= lastUsedStep) continue;
    const expected = hotp(secret, candidate);
    if (crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(code))) return candidate;
  }
  return null;
}

// The link authenticator apps understand (also what a QR code would contain).
function otpauthUrl(secret, accountName, issuer = 'Fischer') {
  const label = encodeURIComponent(`${issuer}:${accountName}`);
  const params = new URLSearchParams({ secret, issuer, algorithm: 'SHA1', digits: String(DIGITS), period: String(STEP_SECONDS) });
  return `otpauth://totp/${label}?${params}`;
}

module.exports = { generateSecret, base32Encode, base32Decode, hotp, totp, verifyTotp, currentStep, otpauthUrl };
