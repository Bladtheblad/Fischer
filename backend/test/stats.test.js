// Tests for the Bankroll Stats Engine math, against numbers worked out by hand.
// Run with: npm test

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { computeStats, hourlyStats, riskOfRuin, bankrollCheck, bigBlindOf } = require('../src/stats');
const { createApp } = require('../src/app');
const { createFakeDb } = require('./fakeDb');

const near = (actual, expected, tolerance = 0.01) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `expected ${expected}, got ${actual}`);

// Three sessions, worked by hand:
//   profit 100 over 4h, −50 over 2h, +30 over 2h
//   total profit 80 over 8h  →  w = $10/hr
//   misses (r − w·h): 100−40 = 60, −50−20 = −70, 30−20 = 10
//   squared ÷ h: 3600/4 = 900, 4900/2 = 2450, 100/2 = 50   → sum 3400
//   σ² = 3400 / (3 − 1) = 1700   →  σ = 41.231 $/hr
//   95% margin = 1.96 × 41.231 / √8 = 28.572  →  [−18.57, +38.57]
const sample = [
  { _id: 'a', date: '2026-11-01', createdAt: new Date(1), gameType: 'cash', stakes: '0.25/0.50', profit: 100, hours: 4, buyIn: 50 },
  { _id: 'b', date: '2026-11-03', createdAt: new Date(2), gameType: 'cash', stakes: '0.25/0.50', profit: -50, hours: 2, buyIn: 50 },
  { _id: 'c', date: '2026-11-02', createdAt: new Date(3), gameType: 'cash', stakes: '0.50/1', profit: 30, hours: 2, buyIn: 100 },
];

test('hourly win rate, standard deviation, and 95% confidence interval', () => {
  const s = hourlyStats(sample);
  assert.equal(s.totalProfit, 80);
  assert.equal(s.totalHours, 8);
  assert.equal(s.winRate, 10);
  near(s.stdDev, Math.sqrt(1700), 1e-9);
  near(s.ci95.margin, 28.572, 0.001);
  near(s.ci95.low, -18.572, 0.001);
  near(s.ci95.high, 38.572, 0.001);
});

test('risk of ruin: e^(−2wB/σ²)', () => {
  // B = $100: e^(−2·10·100/1700) = e^(−1.17647) = 0.30837
  near(riskOfRuin(10, Math.sqrt(1700), 100), 0.30837, 0.00001);
  // B = $1000: e^(−11.7647) ≈ 0.0000078 — a much bigger bankroll is far safer
  near(riskOfRuin(10, Math.sqrt(1700), 1000), 0.0000078, 0.0000001);
  assert.equal(riskOfRuin(-5, 40, 1000), 1, 'losing players eventually go broke');
  assert.equal(riskOfRuin(0, 40, 1000), 1);
  assert.equal(riskOfRuin(10, 40, 0), 1);
  assert.equal(riskOfRuin(10, 40, null), null, 'no bankroll set');
});

test('big blind is read from the stakes', () => {
  assert.equal(bigBlindOf('0.25/0.50'), 0.5);
  assert.equal(bigBlindOf('1/2'), 2);
  assert.equal(bigBlindOf('$1/$2'), 2);
  assert.equal(bigBlindOf('$55 MTT'), null);
});

test('bankroll check uses the stakes you play most', () => {
  // Most hours at 0.25/0.50 → buy-in = 100 × $0.50 = $50; $1,200 is 24 buy-ins → "ok" (20–30)
  const check = bankrollCheck(sample, 1200);
  assert.equal(check.stakes, '0.25/0.50');
  assert.equal(check.buyIn, 50);
  assert.equal(check.buyIns, 24);
  assert.equal(check.status, 'ok');
  assert.equal(bankrollCheck(sample, 600).status, 'short');
  assert.equal(bankrollCheck(sample, 2000).status, 'healthy');
});

test('computeStats: totals, best/worst, breakdown, and a chronological running total', () => {
  const s = computeStats(sample, { bankroll: 1000 });
  assert.equal(s.sessions, 3);
  assert.equal(s.winningSessions, 2);
  assert.equal(s.winningPercent, 66.7);
  assert.equal(s.bestSession, 100);
  assert.equal(s.worstSession, -50);
  assert.deepEqual(s.series.map((p) => [p.date, p.cumulative]), [
    ['2026-11-01', 100], ['2026-11-02', 130], ['2026-11-03', 80],
  ]);
  assert.equal(s.byStakes[0].stakes, '0.25/0.50');
  assert.equal(s.byStakes[0].winRate, 8.33); // 50 profit over 6 hours
  assert.equal(s.notes, null);
});

test('one session: totals only, with a note explaining why', () => {
  const s = computeStats([sample[0]]);
  assert.equal(s.winRate, 25);
  assert.equal(s.stdDev, null);
  assert.equal(s.ci95, null);
  assert.match(s.notes, /at least 2 sessions/);
});

// ---------- The /api/bankroll/stats endpoint ----------

let server;
let base;
before(async () => {
  const app = createApp({ ...createFakeDb(), config: { trustProxy: 'loopback', sessionDays: 7, secureCookies: false } });
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(() => server.close());

const call = (method, path, body, cookie) =>
  fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

test('the stats endpoint uses your starting bankroll plus all your profit', async () => {
  await call('POST', '/auth/register', { firstName: 'S', lastName: 'T', username: 'stat_user', email: 's@example.com', password: 'stats1234' });
  const login = await call('POST', '/auth/login', { identifier: 'stat_user', password: 'stats1234' });
  const cookie = login.headers.get('set-cookie').split(';')[0];

  for (const s of [
    { date: '2026-11-01', buyIn: 50, cashOut: 150, hours: 4 },
    { date: '2026-11-03', buyIn: 100, cashOut: 50, hours: 2 },
    { date: '2026-11-02', buyIn: 50, cashOut: 80, hours: 2 },
  ]) {
    await call('POST', '/bankroll/sessions', { gameType: 'cash', stakes: '0.25/0.50', location: 'Home', ...s }, cookie);
  }

  let body = await (await call('GET', '/bankroll/stats', undefined, cookie)).json();
  assert.equal(body.startingBankroll, null);
  assert.equal(body.stats.riskOfRuin, null, 'no bankroll set yet');
  assert.equal(body.stats.winRate, 10);

  assert.equal((await call('PUT', '/bankroll/settings', { startingBankroll: { $gt: 0 } }, cookie)).status, 400);
  assert.equal((await call('PUT', '/bankroll/settings', { startingBankroll: 920 }, cookie)).status, 200);

  body = await (await call('GET', '/bankroll/stats', undefined, cookie)).json();
  assert.equal(body.startingBankroll, 920);
  assert.equal(body.stats.bankroll, 1000); // 920 + 80 profit
  near(body.stats.riskOfRuin, 0.0000078, 0.000001);

  // Filters narrow the stats but not the bankroll.
  body = await (await call('GET', '/bankroll/stats?from=2026-11-03', undefined, cookie)).json();
  assert.equal(body.stats.sessions, 1);
  assert.equal(body.stats.totalProfit, -50);
  assert.equal(body.stats.bankroll, 1000);
});
