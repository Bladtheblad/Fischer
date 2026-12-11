// Tests for the equity calculator, against known poker matchups. Run with: npm test

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { calculateEquity, readEquityRequest, parseCard, combinations } = require('../src/equity');
const { createApp } = require('../src/app');
const { createFakeDb } = require('./fakeDb');

const cards = (text) => (text ? text.split(' ').map(parseCard) : []);
const near = (actual, expected, tolerance, label) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: expected ${expected} ± ${tolerance}, got ${actual}`);

// Seeded random numbers, so simulation tests give the same result every run.
function seeded(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('cards can be written as As, td or 10h', () => {
  assert.deepEqual(parseCard('As'), { rank: 'A', suit: 's' });
  assert.deepEqual(parseCard('td'), { rank: 'T', suit: 'd' });
  assert.deepEqual(parseCard('10h'), { rank: 'T', suit: 'h' });
  assert.equal(parseCard('1s'), null);
  assert.equal(parseCard('Ax'), null);
  assert.equal(parseCard({ $gt: '' }), null);
});

test('combinations: choosing 2 of 44 cards gives 946 ways', () => {
  let count = 0;
  for (const _ of combinations(Array.from({ length: 44 }, (_, i) => i), 2)) count += 1;
  assert.equal(count, 946);
});

test('AA vs KK preflop is about 82% to 18% (Monte Carlo)', () => {
  const r = calculateEquity({ hands: [cards('As Ah'), cards('Ks Kd')], iterations: 40000, random: seeded(7) });
  assert.equal(r.method, 'monte-carlo');
  assert.equal(r.boards, 40000);
  near(r.players[0].equity, 82, 1, 'AA');
  near(r.players[1].equity, 18, 1, 'KK');
  assert.ok(r.players[0].margin > 0 && r.players[0].margin < 1, 'margin of error is reported');
});

test('QQ vs AKo preflop is about 57% to 43%', () => {
  const r = calculateEquity({ hands: [cards('Qs Qh'), cards('Ac Kd')], iterations: 40000, random: seeded(11) });
  near(r.players[0].equity, 57, 1.2, 'QQ');
  near(r.players[1].equity, 43, 1.2, 'AKo');
});

test('equities always add up to 100%', () => {
  const r = calculateEquity({
    hands: [cards('As Ah'), cards('Ks Kd'), cards('7c 2d')],
    iterations: 5000,
    random: seeded(3),
  });
  const total = r.players.reduce((sum, p) => sum + p.equity, 0);
  near(total, 100, 0.05, 'total');
});

test('on the turn it is exact: 18 outs of 44 cards = 40.91%', () => {
  // A♥K♥ vs 2♣2♦ on Q♥ J♥ 3♠ 7♣. A♥K♥ wins with any of 9 hearts, 3 tens
  // (straight), 3 aces or 3 kings (higher pair): 18 of the 44 unseen cards.
  const r = calculateEquity({ hands: [cards('Ah Kh'), cards('2c 2d')], board: cards('Qh Jh 3s 7c') });
  assert.equal(r.method, 'exact');
  assert.equal(r.boards, 44);
  assert.equal(r.players[0].equity, 40.91);
  assert.equal(r.players[1].equity, 59.09);
  assert.equal(r.players[0].margin, 0, 'exact results have no margin of error');
  assert.equal(r.players[0].madeHand, 'High card');
  assert.equal(r.players[1].madeHand, 'Pair');
});

test('on the flop it tries all 990 turn-and-river cards', () => {
  const r = calculateEquity({ hands: [cards('Ah Kh'), cards('2c 2d')], board: cards('Qh Jh 3s') });
  assert.equal(r.method, 'exact');
  assert.equal(r.boards, 990); // 45 unseen cards, choose 2
});

test('on the river the result is certain, and split pots are shared', () => {
  const r = calculateEquity({ hands: [cards('Ah Kh'), cards('2c 2d')], board: cards('Qh Jh 3s 7c 8h') });
  assert.equal(r.players[0].equity, 100);
  assert.equal(r.players[0].madeHand, 'Flush');

  const chop = calculateEquity({ hands: [cards('2c 3d'), cards('4c 5d')], board: cards('Ah Kh Qh Jh Th') });
  assert.equal(chop.players[0].equity, 50, 'royal flush on the board: everyone splits');
  assert.equal(chop.players[0].tie, 100);
});

test('requests are validated', () => {
  const err = (body) => readEquityRequest(body).error;
  assert.match(err({ hands: [['As', 'Ah']] }), /2 to 6 hands/);
  assert.match(err({ hands: [['As', 'Ah'], ['Ks']] }), /exactly 2 cards/);
  assert.match(err({ hands: [['As', 'Ah'], ['As', 'Kd']] }), /As is used twice/);
  assert.match(err({ hands: [['As', 'Ah'], ['Ks', 'Kd']], board: ['2c'] }), /0, 3, 4 or 5 cards/);
  assert.match(err({ hands: [['As', 'Ah'], ['Ks', 'Zz']] }), /isn't valid/);
  assert.match(err({ hands: [['As', 'Ah'], ['Ks', 'Kd']], iterations: 10000000 }), /Simulations/);
  assert.match(err({ hands: { $gt: '' } }), /2 to 6 hands/);
  assert.equal(err({ hands: [['As', 'Ah'], ['Ks', 'Kd']], board: ['2c', '7h', '9d'] }), undefined);
});

// ---------- API ----------

let server;
let base;
let cookie;

before(async () => {
  const app = createApp({ ...createFakeDb(), config: { trustProxy: 'loopback', sessionDays: 7, secureCookies: false } });
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}/api`;
  const user = { firstName: 'Ed', lastName: 'Thorp', username: 'ed_thorp', email: 'ed@example.com', password: 'beatthedealer1' };
  const post = (path, body) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  await post('/auth/register', user);
  const res = await post('/auth/login', { identifier: user.username, password: user.password });
  cookie = res.headers.get('set-cookie').split(';')[0];
});

after(() => server.close());

const equity = (body, withCookie = cookie) =>
  fetch(base + '/equity', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(withCookie ? { Cookie: withCookie } : {}) },
    body: JSON.stringify(body),
  });

test('the equity API needs a login', async () => {
  assert.equal((await equity({ hands: [['As', 'Ah'], ['Ks', 'Kd']] }, null)).status, 401);
});

test('the equity API returns equities, method and timing', async () => {
  const res = await equity({ hands: [['Ah', 'Kh'], ['2c', '2d']], board: ['Qh', 'Jh', '3s', '7c'] });
  assert.equal(res.status, 200);
  const r = await res.json();
  assert.equal(r.method, 'exact');
  assert.equal(r.players[0].equity, 40.91);
  assert.equal(typeof r.durationMs, 'number');
});

test('the equity API rejects bad input', async () => {
  assert.equal((await equity({ hands: [['As', 'As'], ['Ks', 'Kd']] })).status, 400);
  assert.equal((await equity({ hands: { $where: 'sleep(1000)' } })).status, 400);
});
