// Tests for the bankroll sessions API. Run with: npm test

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { createFakeDb } = require('./fakeDb');

let server;
let base;

before(async () => {
  const app = createApp({ ...createFakeDb(), config: { trustProxy: 'loopback', sessionDays: 7, secureCookies: false } });
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}/api`;
});

after(() => server.close());

function call(method, path, body, cookie) {
  return fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function signUp(username) {
  await call('POST', '/auth/register', { firstName: 'A', lastName: 'B', username, email: `${username}@example.com`, password: 'stack1234' });
  const res = await call('POST', '/auth/login', { identifier: username, password: 'stack1234' });
  return res.headers.get('set-cookie').split(';')[0];
}

const session = (over = {}) => ({
  date: '2026-11-20', gameType: 'cash', stakes: '0.25/0.50', location: 'Borgata',
  buyIn: 50, cashOut: 112.5, hours: 3.5, notes: 'Good table', ...over,
});

let alice;
let bob;

test('sessions need a login', async () => {
  assert.equal((await call('GET', '/bankroll/sessions')).status, 401);
  assert.equal((await call('POST', '/bankroll/sessions', session())).status, 401);
});

test('logging a session stores it and computes the profit', async () => {
  alice = await signUp('alice_bank');
  bob = await signUp('bob_bank');
  const res = await call('POST', '/bankroll/sessions', session(), alice);
  assert.equal(res.status, 201);
  const { session: saved } = await res.json();
  assert.equal(saved.profit, 62.5);
  assert.equal(saved.stakes, '0.25/0.50');
  assert.match(saved.id, /^[0-9a-f]{24}$/);
});

test('amounts sent as text are accepted', async () => {
  const res = await call('POST', '/bankroll/sessions', session({ date: '2026-11-22', buyIn: '100', cashOut: '40.25', hours: '2' }), alice);
  assert.equal(res.status, 201);
  assert.equal((await res.json()).session.profit, -59.75);
});

test('every field is validated', async () => {
  const res = await call('POST', '/bankroll/sessions', {
    date: '2026-02-30', gameType: 'roulette', stakes: '', location: '', buyIn: -5, cashOut: 'lots', hours: 0, notes: 'x'.repeat(501),
  }, alice);
  assert.equal(res.status, 400);
  const { fields } = await res.json();
  for (const f of ['date', 'gameType', 'stakes', 'location', 'buyIn', 'cashOut', 'hours', 'notes']) assert.ok(fields[f], f);
});

test('future dates are rejected', async () => {
  const res = await call('POST', '/bankroll/sessions', session({ date: '2099-01-01' }), alice);
  assert.equal(res.status, 400);
});

test('NoSQL injection in session fields is rejected', async () => {
  const res = await call('POST', '/bankroll/sessions', session({ buyIn: { $gt: 0 }, location: { $ne: null } }), alice);
  assert.equal(res.status, 400);
});

test('users only see their own sessions', async () => {
  await call('POST', '/bankroll/sessions', session({ location: 'Bob home game' }), bob);
  const a = await (await call('GET', '/bankroll/sessions', undefined, alice)).json();
  const b = await (await call('GET', '/bankroll/sessions', undefined, bob)).json();
  assert.equal(a.count, 2);
  assert.equal(b.count, 1);
  assert.ok(a.sessions.every((s) => s.location !== 'Bob home game'));
});

test('sessions come back newest first', async () => {
  const { sessions } = await (await call('GET', '/bankroll/sessions', undefined, alice)).json();
  assert.deepEqual(sessions.map((s) => s.date), ['2026-11-22', '2026-11-20']);
});

test('filters: date range, game type, stakes, and text search', async () => {
  await call('POST', '/bankroll/sessions', session({ date: '2026-10-05', gameType: 'tournament', stakes: '$55 MTT', location: 'PokerStars' }), alice);
  const get = async (qs) => (await (await call('GET', `/bankroll/sessions?${qs}`, undefined, alice)).json()).sessions;

  assert.equal((await get('from=2026-11-01')).length, 2);
  assert.equal((await get('to=2026-10-31')).length, 1);
  assert.equal((await get('gameType=tournament'))[0].location, 'PokerStars');
  assert.equal((await get('stakes=0.25%2F0.50')).length, 2);
  assert.equal((await get('q=borg')).length, 2, 'case-insensitive search');
  assert.equal((await get('q=.*')).length, 0, 'regex characters are treated as plain text');
  assert.equal((await get('from=nonsense&to=2026-13-45')).length, 3, 'invalid dates are ignored, not "match nothing"');
});

test('you can delete your own session but not someone else\'s', async () => {
  const bobs = (await (await call('GET', '/bankroll/sessions', undefined, bob)).json()).sessions;
  assert.equal((await call('DELETE', `/bankroll/sessions/${bobs[0].id}`, undefined, alice)).status, 404);
  assert.equal((await call('DELETE', `/bankroll/sessions/${bobs[0].id}`, undefined, bob)).status, 200);
  assert.equal((await call('DELETE', '/bankroll/sessions/not-an-id', undefined, bob)).status, 404);
  const after = await (await call('GET', '/bankroll/sessions', undefined, bob)).json();
  assert.equal(after.count, 0);
});
