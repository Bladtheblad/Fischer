// The math behind the Bankroll Stats Engine. Pure functions (no database), so
// every formula can be checked by hand in the tests.
//
// Each session i has a profit r_i (cash-out minus buy-in) and a length h_i in hours.
//
//   Hourly win rate      w = Σr / Σh
//   Hourly std. dev.     σ = sqrt( Σ (r_i − w·h_i)² / h_i  ÷  (n − 1) )
//       Treats each hour as an independent result: a session of h hours then has
//       variance σ²·h, which is why each squared miss is divided by h_i.
//   95% confidence       w ± 1.96 · σ / sqrt(Σh)
//       The range the true win rate is in with 95% confidence. A wide range means
//       the sample is too small to tell skill from luck yet.
//   Risk of ruin         RoR = e^(−2·w·B / σ²)   for bankroll B and w > 0
//       The chance of ever losing the whole bankroll at this win rate and variance
//       (the standard drift/variance result for a random walk). If w ≤ 0 it's 100%.

const Z_95 = 1.96;
const MIN_SESSIONS_FOR_SPREAD = 2;

function round(n, places = 2) {
  if (n === null || n === undefined || !Number.isFinite(n)) return null;
  const f = 10 ** places;
  return Math.round(n * f) / f;
}

function hourlyStats(sessions) {
  const n = sessions.length;
  const totalProfit = sessions.reduce((sum, s) => sum + s.profit, 0);
  const totalHours = sessions.reduce((sum, s) => sum + s.hours, 0);
  const winRate = totalHours > 0 ? totalProfit / totalHours : null;

  let stdDev = null;
  let ci95 = null;
  if (n >= MIN_SESSIONS_FOR_SPREAD && totalHours > 0) {
    const sumSquares = sessions.reduce((sum, s) => sum + (s.profit - winRate * s.hours) ** 2 / s.hours, 0);
    stdDev = Math.sqrt(sumSquares / (n - 1));
    const margin = (Z_95 * stdDev) / Math.sqrt(totalHours);
    ci95 = { low: winRate - margin, high: winRate + margin, margin };
  }
  return { n, totalProfit, totalHours, winRate, stdDev, ci95 };
}

function riskOfRuin(winRate, stdDev, bankroll) {
  if (winRate === null || stdDev === null || bankroll === null || bankroll === undefined) return null;
  if (bankroll <= 0) return 1;
  if (winRate <= 0) return 1; // losing or break-even players eventually go broke
  if (stdDev === 0) return 0;
  return Math.exp((-2 * winRate * bankroll) / stdDev ** 2);
}

// Big blind from stakes like "0.25/0.50" or "1/2"; null for anything else.
function bigBlindOf(stakes) {
  const match = /^\$?(\d+(?:\.\d+)?)\s*\/\s*\$?(\d+(?:\.\d+)?)$/.exec(String(stakes).trim());
  return match ? Number(match[2]) : null;
}

// Common rule of thumb: keep 20–30 buy-ins for cash games (a buy-in = 100 big
// blinds), and about 100 average buy-ins for tournaments.
function bankrollCheck(sessions, bankroll) {
  if (bankroll === null || bankroll === undefined || sessions.length === 0) return null;

  const hoursByStakes = new Map();
  for (const s of sessions.filter((x) => x.gameType === 'cash')) {
    hoursByStakes.set(s.stakes, (hoursByStakes.get(s.stakes) || 0) + s.hours);
  }
  const mainCash = [...hoursByStakes.entries()].sort((a, b) => b[1] - a[1])[0];
  if (mainCash && bigBlindOf(mainCash[0])) {
    const buyIn = 100 * bigBlindOf(mainCash[0]);
    const buyIns = bankroll / buyIn;
    return {
      gameType: 'cash',
      stakes: mainCash[0],
      buyIn,
      buyIns: round(buyIns, 1),
      recommendedMin: 20,
      recommendedComfortable: 30,
      status: buyIns >= 30 ? 'healthy' : buyIns >= 20 ? 'ok' : 'short',
    };
  }

  const tournaments = sessions.filter((x) => x.gameType === 'tournament');
  if (tournaments.length) {
    const buyIn = tournaments.reduce((sum, s) => sum + s.buyIn, 0) / tournaments.length;
    if (buyIn <= 0) return null;
    const buyIns = bankroll / buyIn;
    return {
      gameType: 'tournament',
      stakes: 'average tournament',
      buyIn: round(buyIn),
      buyIns: round(buyIns, 1),
      recommendedMin: 50,
      recommendedComfortable: 100,
      status: buyIns >= 100 ? 'healthy' : buyIns >= 50 ? 'ok' : 'short',
    };
  }
  return null;
}

// Everything the Stats page shows, for the sessions passed in (already filtered).
// `bankroll` is the user's current bankroll (starting bankroll + all-time profit).
function computeStats(sessions, { bankroll = null } = {}) {
  const hourly = hourlyStats(sessions);
  const profits = sessions.map((s) => s.profit);
  const winning = profits.filter((p) => p > 0).length;

  const byStakesMap = new Map();
  for (const s of sessions) {
    const key = `${s.gameType}|${s.stakes}`;
    const entry = byStakesMap.get(key) || { gameType: s.gameType, stakes: s.stakes, sessions: 0, hours: 0, profit: 0 };
    entry.sessions += 1;
    entry.hours += s.hours;
    entry.profit += s.profit;
    byStakesMap.set(key, entry);
  }
  const byStakes = [...byStakesMap.values()]
    .map((e) => ({ ...e, hours: round(e.hours), profit: round(e.profit), winRate: round(e.profit / e.hours) }))
    .sort((a, b) => b.hours - a.hours);

  // Oldest first, with a running total, for the bankroll graph.
  const chronological = [...sessions].sort((a, b) =>
    a.date === b.date ? new Date(a.createdAt) - new Date(b.createdAt) : a.date < b.date ? -1 : 1
  );
  let running = 0;
  const series = chronological.map((s) => {
    running += s.profit;
    return { id: String(s._id), date: s.date, profit: s.profit, cumulative: round(running) };
  });

  const ror = riskOfRuin(hourly.winRate, hourly.stdDev, bankroll);

  return {
    sessions: hourly.n,
    totalProfit: round(hourly.totalProfit),
    totalHours: round(hourly.totalHours),
    winRate: round(hourly.winRate),
    stdDev: round(hourly.stdDev),
    ci95: hourly.ci95 && { low: round(hourly.ci95.low), high: round(hourly.ci95.high), margin: round(hourly.ci95.margin) },
    winningSessions: winning,
    winningPercent: hourly.n ? round((winning / hourly.n) * 100, 1) : null,
    bestSession: profits.length ? round(Math.max(...profits)) : null,
    worstSession: profits.length ? round(Math.min(...profits)) : null,
    bankroll: round(bankroll),
    // 4 significant digits, so a tiny risk shows as tiny instead of rounding to 0.
    riskOfRuin: ror === null ? null : Number(ror.toPrecision(4)),
    bankrollCheck: bankrollCheck(sessions, bankroll),
    byStakes,
    series,
    notes: hourly.n < MIN_SESSIONS_FOR_SPREAD
      ? 'Log at least 2 sessions to see your standard deviation, confidence interval, and risk of ruin.'
      : null,
  };
}

module.exports = { computeStats, hourlyStats, riskOfRuin, bankrollCheck, bigBlindOf, Z_95 };
