// Tests for two-step verification (TOTP). Run with: npm test

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { createFakeDb } = require('./fakeDb');
const { totp, hotp, verifyTotp, base32Encode, base32Decode, currentStep } = require('../src/totp');

// ---------- The code generator itself ----------

// Official test vectors from RFC 6238 (secret = ASCII "12345678901234567890").
// These prove our codes match what every authenticator app computes.
test('TOTP matches the RFC 6238 test vectors', () => {
  const secret = base32Encode(Buffer.from('12345678901234567890'));
  assert.equal(secret, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.equal(totp(secret, 59 * 1000), '287082');
  assert.equal(totp(secret, 1111111109 * 1000), '081804');
  assert.equal(totp(secret, 1234567890 * 1000), '005924');
  assert.equal(totp(secret, 2000000000 * 1000), '279037');
});

test('base32 round-trips and ignores spaces and lowercase', () => {
  const bytes = Buffer.from([0, 1, 2, 250, 251, 252, 253, 254, 255]);
  const encoded = base32Encode(bytes);
  assert.deepEqual(base32Decode(encoded), bytes);
  assert.deepEqual(base32Decode(encoded.toLowerCase().replace(/(.{4})/g, '$1 ')), bytes);
});

test('verifyTotp allows ±30 seconds of clock drift, and blocks reuse', () => {
  const secret = base32Encode(Buffer.from('12345678901234567890'));
  const now = 1234567890 * 1000;
  const step = currentStep(now);
  assert.equal(verifyTotp(secret, hotp(secret, step - 1), { now }), step - 1);
  assert.equal(verifyTotp(secret, hotp(secret, step + 1), { now }), step + 1);
  assert.equal(verifyTotp(secret, hotp(secret, step + 2), { now }), null, 'too far in the future');
  assert.equal(verifyTotp(secret, hotp(secret, step), { now, lastUsedStep: step }), null, 'already used');
  assert.equal(verifyTotp(secret, 'abcdef', { now }), null);
});

// ---------- The API ----------

let server;
let base;
let db;

before(async () => {
  db = createFakeDb();
  const app = createApp({ ...db, config: { trustProxy: 'loopback', sessionDays: 7, secureCookies: false } });
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}/api`;
});

after(() => server.close());

function post(path, body, cookie) {
  return fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(body),
  });
}

function cookieFrom(res, name) {
  const header = res.headers.getSetCookie().find((c) => c.startsWith(name + '='));
  return header ? { pair: header.split(';')[0], header } : null;
}

const user = { firstName: 'Mia', lastName: 'Nash', username: 'mia_nash', email: 'mia@example.com', password: 'equity2026' };
let session;
let secret;

test('a new account has MFA off', async () => {
  assert.equal((await post('/auth/register', user)).status, 201);
  const res = await post('/auth/login', { identifier: user.username, password: user.password });
  assert.equal(res.status, 200);
  session = cookieFrom(res, 'fischer_session').pair;
  const me = await (await fetch(base + '/auth/me', { headers: { Cookie: session } })).json();
  assert.equal(me.user.mfaEnabled, false);
});

test('setup requires being logged in', async () => {
  assert.equal((await post('/auth/mfa/setup', {})).status, 401);
});

test('setup returns a secret and an otpauth link for the app', async () => {
  const res = await post('/auth/mfa/setup', {}, session);
  assert.equal(res.status, 200);
  const body = await res.json();
  secret = body.secret;
  assert.match(secret, /^[A-Z2-7]{32}$/);
  assert.match(body.otpauthUrl, /^otpauth:\/\/totp\/Fischer%3Amia_nash\?secret=/);
});

test('enable rejects a wrong code and an injection attempt', async () => {
  const wrong = String((Number(totp(secret)) + 1) % 1000000).padStart(6, '0');
  assert.equal((await post('/auth/mfa/enable', { code: wrong }, session)).status, 400);
  assert.equal((await post('/auth/mfa/enable', { code: { $gt: '' } }, session)).status, 400);
});

test('enable accepts the current code from the app', async () => {
  const res = await post('/auth/mfa/enable', { code: totp(secret) }, session);
  assert.equal(res.status, 200);
  const me = await (await fetch(base + '/auth/me', { headers: { Cookie: session } })).json();
  assert.equal(me.user.mfaEnabled, true);
});

let challenge;

test('with MFA on, the right password alone does NOT log you in', async () => {
  await post('/auth/logout', {}, session);
  const res = await post('/auth/login', { identifier: user.username, password: user.password });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).mfaRequired, true);
  assert.equal(cookieFrom(res, 'fischer_session'), null, 'no session yet');
  const mfaCookie = cookieFrom(res, 'fischer_mfa');
  assert.ok(mfaCookie, 'challenge cookie set');
  assert.match(mfaCookie.header, /HttpOnly/i);
  assert.match(mfaCookie.header, /Path=\/api\/auth\/mfa/);
  challenge = mfaCookie.pair;
});

test('verify needs the challenge cookie', async () => {
  const res = await post('/auth/mfa/verify', { code: totp(secret) });
  assert.equal(res.status, 401);
});

test('verify rejects a wrong code, and reusing the code used to turn MFA on', async () => {
  const wrong = String((Number(totp(secret)) + 1) % 1000000).padStart(6, '0');
  assert.equal((await post('/auth/mfa/verify', { code: wrong }, challenge)).status, 401);
  // The code that enabled MFA was already used, so it can't be replayed.
  assert.equal((await post('/auth/mfa/verify', { code: totp(secret) }, challenge)).status, 401);
});

test('verify with a fresh code logs you in', async () => {
  // The next 30-second code is accepted (±1 step of clock drift is allowed).
  const res = await post('/auth/mfa/verify', { code: totp(secret, Date.now() + 30000) }, challenge);
  assert.equal(res.status, 200);
  const sessionCookie = cookieFrom(res, 'fischer_session');
  assert.ok(sessionCookie, 'session cookie set');
  session = sessionCookie.pair;
  const me = await fetch(base + '/auth/me', { headers: { Cookie: session } });
  assert.equal(me.status, 200);
});

test('a challenge is single-use', async () => {
  const res = await post('/auth/mfa/verify', { code: totp(secret, Date.now() + 30000) }, challenge);
  assert.equal(res.status, 401);
});

test('a challenge is locked after 5 wrong codes', async () => {
  const login = await post('/auth/login', { identifier: user.username, password: user.password });
  const fresh = cookieFrom(login, 'fischer_mfa').pair;
  for (let i = 0; i < 5; i++) await post('/auth/mfa/verify', { code: '000000' }, fresh);
  const res = await post('/auth/mfa/verify', { code: totp(secret, Date.now() + 30000) }, fresh);
  assert.equal(res.status, 401);
  assert.equal((await res.json()).restart, true);
});

test('disable needs a valid code, then MFA is off', async () => {
  // In real use the next code comes 30 seconds later; here we rewind the
  // "last used" marker instead of waiting.
  db.users.docs.find((u) => u.username === 'mia_nash').mfaLastStep = currentStep() - 2;
  assert.equal((await post('/auth/mfa/disable', { code: '123' }, session)).status, 400);
  const res = await post('/auth/mfa/disable', { code: totp(secret) }, session);
  assert.equal(res.status, 200);
  const me = await (await fetch(base + '/auth/me', { headers: { Cookie: session } })).json();
  assert.equal(me.user.mfaEnabled, false);
});
