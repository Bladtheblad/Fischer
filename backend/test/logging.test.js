// Tests for the custom security log. Run with: npm test

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../src/app');
const { createFakeDb } = require('./fakeDb');
const { createAuditLogger, hashForLog } = require('../src/logger');

let server;
let base;
const events = [];

before(async () => {
  const audit = (event, req, fields = {}) => events.push({ event, ip: req && req.ip, ...fields });
  const app = createApp({ ...createFakeDb(), audit, config: { trustProxy: 'loopback', sessionDays: 7, secureCookies: false } });
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}/api`;
});

after(() => server.close());

function post(p, body, cookie) {
  return fetch(base + p, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(body),
  });
}

const PASSWORD = 'SecretRiver42';
const account = { firstName: 'Lee', lastName: 'Kelly', username: 'lee_kelly', email: 'lee@example.com', password: PASSWORD };
const find = (name) => events.filter((e) => e.event === name);

test('sign-up is logged with how the password was hashed, not the password', async () => {
  await post('/auth/register', account);
  const [entry] = find('user.registered');
  assert.equal(entry.username, 'lee_kelly');
  assert.equal(entry.password.algorithm, 'scrypt');
  assert.equal(entry.password.salted, true);
  assert.equal(entry.password.plaintextStored, false);
});

test('a failed login logs a hashed fingerprint of the username, never what was typed', async () => {
  await post('/auth/login', { identifier: 'lee_kelly', password: 'wrongpass1' });
  await post('/auth/login', { identifier: PASSWORD, password: PASSWORD }); // password typed into the username box
  const failed = find('auth.login.failed');
  assert.equal(failed[0].reason, 'bad_password');
  assert.equal(failed[0].identifierHash, hashForLog('lee_kelly'));
  assert.equal(failed[1].reason, 'unknown_user');
  assert.match(failed[1].identifierHash, /^sha256:[0-9a-f]{16}$/);
});

test('a successful login and a logout are logged', async () => {
  const res = await post('/auth/login', { identifier: 'lee_kelly', password: PASSWORD });
  const cookie = res.headers.get('set-cookie').split(';')[0];
  assert.equal(find('auth.login.succeeded')[0].username, 'lee_kelly');
  await post('/auth/logout', {}, cookie);
  assert.equal(find('auth.logout').length, 1);
});

test('a NoSQL injection attempt is logged as a security event', async () => {
  await post('/auth/login', { identifier: { $gt: '' }, password: { $gt: '' } });
  const [entry] = find('security.injection_attempt');
  assert.deepEqual(entry.fields, ['identifier', 'password']);
});

test('hitting the rate limit is logged once', async () => {
  for (let i = 0; i < 12; i++) await post('/auth/login', { identifier: 'lee_kelly', password: 'wrongpass1' });
  assert.equal(find('security.rate_limited').length, 1);
});

test('the plaintext password appears in NO log entry', () => {
  const everything = JSON.stringify(events);
  assert.ok(events.length > 10);
  assert.ok(!everything.includes(PASSWORD), 'password leaked into the log');
  assert.ok(!everything.includes('scrypt$'), 'stored hash leaked into the log');
});

test('the logger writes one JSON line per event to the log file', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fischer-log-')), 'app.log');
  const audit = createAuditLogger({ file });
  audit('auth.login.failed', { ip: '10.0.2.2', originalUrl: '/api/auth/login' }, { reason: 'bad_password' });
  audit('user.registered', { ip: '10.0.2.2', originalUrl: '/api/auth/register' }, { username: 'x' });
  await new Promise((resolve) => setTimeout(resolve, 50));
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 2);
  assert.equal(lines[0].level, 'warn');
  assert.equal(lines[0].event, 'auth.login.failed');
  assert.equal(lines[1].level, 'info');
  assert.ok(!Number.isNaN(Date.parse(lines[0].time)));
});
