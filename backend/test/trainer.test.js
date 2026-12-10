// Tests for the Pascal Trainer: opening ranges and the trainer API. Run with: npm test

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { createFakeDb } = require('./fakeDb');
const { CHARTS, RANKS, expandToken, handClass, combos, correctAction, TOTAL_COMBOS } = require('../src/ranges');
const { computeTrainerStats } = require('../src/trainer');

// ---------- Ranges ----------

test('range notation expands correctly', () => {
  assert.deepEqual(expandToken('QQ+'), ['QQ', 'KK', 'AA']);
  assert.deepEqual(expandToken('KTo+'), ['KTo', 'KJo', 'KQo']);
  assert.deepEqual(expandToken('A2s+').length, 12);
  assert.deepEqual(expandToken('T9s'), ['T9s']);
  assert.throws(() => expandToken('9Ts'), /higher card first/);
  assert.throws(() => expandToken('XYZ'));
});

test('hand classes: pairs, suited, offsuit, in either card order', () => {
  assert.equal(handClass({ rank: 'T', suit: 'h' }, { rank: 'A', suit: 'h' }), 'ATs');
  assert.equal(handClass({ rank: 'K', suit: 's' }, { rank: 'Q', suit: 'd' }), 'KQo');
  assert.equal(handClass({ rank: '7', suit: 'c' }, { rank: '7', suit: 'd' }), '77');
});

test('all 169 hand classes add up to 1,326 two-card combinations', () => {
  let total = 0;
  for (let i = 0; i < 13; i++) {
    for (let j = 0; j < 13; j++) {
      const hand = i === j ? RANKS[i] + RANKS[j] : i < j ? RANKS[i] + RANKS[j] + 's' : RANKS[j] + RANKS[i] + 'o';
      total += combos(hand);
    }
  }
  assert.equal(total, TOTAL_COMBOS);
});

test('ranges widen from early to late position', () => {
  const order = ['UTG', 'HJ', 'CO', 'BTN'];
  for (let i = 1; i < order.length; i++) {
    const earlier = CHARTS.get(order[i - 1]);
    const later = CHARTS.get(order[i]);
    assert.ok(later.percent > earlier.percent, `${order[i]} should open more hands than ${order[i - 1]}`);
    for (const hand of earlier.hands) assert.ok(later.hands.has(hand), `${hand} raised from ${order[i - 1]} should be raised from ${order[i]}`);
  }
  assert.ok(CHARTS.get('UTG').percent > 14 && CHARTS.get('UTG').percent < 20);
  assert.ok(CHARTS.get('BTN').percent > 38 && CHARTS.get('BTN').percent < 50);
});

test('textbook decisions come out right', () => {
  assert.equal(correctAction('UTG', 'AA'), 'raise');
  assert.equal(correctAction('UTG', '72o'), 'fold');
  assert.equal(correctAction('UTG', 'KTo'), 'fold');
  assert.equal(correctAction('BTN', 'KTo'), 'raise');
  assert.equal(correctAction('CO', '22'), 'raise');
  assert.equal(correctAction('HJ', '22'), 'fold');
  assert.equal(correctAction('BTN', '72o'), 'fold');
});

// ---------- Stats ----------

test('trainer stats: accuracy, streak, and a coaching tip for the weakest spot', () => {
  const h = (position, correct, action) => ({ position, correct, action });
  // newest first
  const answered = [
    h('CO', true, 'raise'), h('CO', true, 'fold'),
    h('BTN', false, 'fold'), h('BTN', false, 'fold'), h('BTN', true, 'raise'), h('BTN', false, 'fold'), h('BTN', true, 'raise'),
    h('UTG', true, 'fold'),
  ];
  const s = computeTrainerStats(answered);
  assert.equal(s.played, 8);
  assert.equal(s.correct, 5);
  assert.equal(s.accuracy, 62.5);
  assert.equal(s.streak, 2);
  const btn = s.byPosition.find((p) => p.position === 'BTN');
  assert.equal(btn.accuracy, 40);
  assert.equal(btn.tooTight, 3);
  assert.match(s.tip, /Button \(40% correct\)\. You fold too many hands/);
});

// ---------- API ----------

let server;
let base;
let cookie;
let nextDeal;

before(async () => {
  const db = createFakeDb();
  const app = createApp({
    ...db,
    config: { trustProxy: 'loopback', sessionDays: 7, secureCookies: false },
    dealCards: async () => nextDeal,
    randomPosition: () => nextDeal.position,
  });
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}/api`;

  const user = { firstName: 'Pat', lastName: 'Pascal', username: 'pat_pascal', email: 'pat@example.com', password: 'triangle1654' };
  await call('POST', '/auth/register', user);
  const res = await call('POST', '/auth/login', { identifier: user.username, password: user.password });
  cookie = res.headers.get('set-cookie').split(';')[0];
});

after(() => server.close());

function call(method, path, body, withCookie = cookie) {
  return fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(withCookie ? { Cookie: withCookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const deal = async (cards, position) => {
  nextDeal = { cards, source: 'deckofcardsapi.com', position };
  return (await call('POST', '/trainer/deal')).json();
};
const AA = [{ rank: 'A', suit: 's' }, { rank: 'A', suit: 'h' }];
const SEVEN_TWO = [{ rank: '7', suit: 'c' }, { rank: '2', suit: 'd' }];
const KTo = [{ rank: 'K', suit: 'c' }, { rank: 'T', suit: 'd' }];

test('the trainer needs a login', async () => {
  assert.equal((await call('POST', '/trainer/deal', undefined, null)).status, 401);
});

test('a deal shows the cards and position but not the answer', async () => {
  const d = await deal(AA, 'UTG');
  assert.match(d.handId, /^[0-9a-f]{24}$/);
  assert.deepEqual(d.cards, AA);
  assert.equal(d.position.key, 'UTG');
  assert.equal(d.position.name, 'Under the Gun');
  assert.equal(d.source, 'deckofcardsapi.com');
  assert.equal(d.correctAction, undefined, 'the answer must not be sent before the user answers');
});

test('answers are scored on the server with an explanation', async () => {
  let d = await deal(AA, 'UTG');
  let r = await (await call('POST', '/trainer/answer', { handId: d.handId, action: 'raise' })).json();
  assert.equal(r.correct, true);
  assert.equal(r.hand, 'AA');
  assert.match(r.explanation, /AA is in the Under the Gun opening range/);

  d = await deal(KTo, 'UTG');
  r = await (await call('POST', '/trainer/answer', { handId: d.handId, action: 'raise' })).json();
  assert.equal(r.correct, false);
  assert.equal(r.correctAction, 'fold');

  d = await deal(KTo, 'BTN');
  r = await (await call('POST', '/trainer/answer', { handId: d.handId, action: 'fold' })).json();
  assert.equal(r.correct, false);
  assert.equal(r.correctAction, 'raise');
});

test('a hand can only be answered once', async () => {
  const d = await deal(SEVEN_TWO, 'CO');
  assert.equal((await call('POST', '/trainer/answer', { handId: d.handId, action: 'fold' })).status, 200);
  assert.equal((await call('POST', '/trainer/answer', { handId: d.handId, action: 'raise' })).status, 404);
});

test('dealing a new hand closes the unanswered one', async () => {
  const first = await deal(AA, 'CO');
  await deal(SEVEN_TWO, 'CO');
  assert.equal((await call('POST', '/trainer/answer', { handId: first.handId, action: 'raise' })).status, 404);
});

test('bad answers and injection attempts are rejected', async () => {
  const d = await deal(AA, 'CO');
  assert.equal((await call('POST', '/trainer/answer', { handId: d.handId, action: 'call' })).status, 400);
  assert.equal((await call('POST', '/trainer/answer', { handId: { $ne: null }, action: 'raise' })).status, 400);
  assert.equal((await call('POST', '/trainer/answer', { handId: 'abc', action: 'raise' })).status, 400);
});

test('stats count only answered hands', async () => {
  const { stats } = await (await call('GET', '/trainer/stats')).json();
  assert.equal(stats.played, 4); // AA ✓, KTo UTG ✗, KTo BTN ✗, 72o ✓
  assert.equal(stats.correct, 2);
  assert.equal(stats.accuracy, 50);
  assert.equal(stats.byPosition.find((p) => p.position === 'UTG').played, 2);
});

test('ranges endpoint returns every position chart', async () => {
  const { positions } = await (await call('GET', '/trainer/ranges')).json();
  assert.deepEqual(positions.map((p) => p.key), ['UTG', 'HJ', 'CO', 'BTN', 'SB']);
  assert.ok(positions[0].hands.includes('AA'));
  assert.ok(!positions[0].hands.includes('72o'));
});
