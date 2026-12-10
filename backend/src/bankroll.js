// Bankroll tracker: the poker sessions a user logs (date, game, stakes, buy-in,
// cash-out, hours). Every route needs a login, and users only ever see or change
// their own sessions.
//
//   POST   /api/bankroll/sessions       log a session
//   GET    /api/bankroll/sessions       list sessions, with optional filters:
//                                       ?from=YYYY-MM-DD&to=YYYY-MM-DD&gameType=cash&stakes=0.25/0.50&q=casino
//   DELETE /api/bankroll/sessions/:id   delete one of your sessions
//   GET    /api/bankroll/stats          win rate, 95% confidence interval, std. dev., risk of ruin (same filters)
//   PUT    /api/bankroll/settings       { startingBankroll } used for risk of ruin and the bankroll check

const express = require('express');
const { ObjectId } = require('mongodb');
const { computeStats } = require('./stats');

const MAX_AMOUNT = 1_000_000;
const MAX_RESULTS = 500;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const STAKES_RE = /^[0-9A-Za-z.$/+\- ]{1,20}$/;

// ---------- Validation (every field checked on the server) ----------

function isRealDate(text) {
  if (typeof text !== 'string' || !DATE_RE.test(text)) return false;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text;
}

// Accepts 25, 25.5, "25", "25.50". Rejects objects, so { "$gt": 0 } can't sneak in.
function readAmount(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && /^\d+(\.\d+)?$/.test(value.trim())) return Number(value);
  return null;
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function validateSession(body) {
  const b = body && typeof body === 'object' ? body : {};
  const errors = {};
  const text = (v) => (typeof v === 'string' ? v.trim() : null);

  const date = text(b.date);
  const today = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10); // allow for time zones
  if (!isRealDate(date) || date < '2000-01-01' || date > today) errors.date = 'Enter the date you played.';

  const gameType = text(b.gameType);
  if (gameType !== 'cash' && gameType !== 'tournament') errors.gameType = 'Choose cash game or tournament.';

  const stakes = text(b.stakes);
  if (!stakes || !STAKES_RE.test(stakes)) errors.stakes = 'Enter the stakes, for example 0.25/0.50.';

  const location = text(b.location);
  if (!location || location.length > 60) errors.location = 'Enter where you played (up to 60 characters).';

  const buyIn = readAmount(b.buyIn);
  if (buyIn === null || buyIn < 0 || buyIn > MAX_AMOUNT) errors.buyIn = 'Enter your total buy-in in dollars.';

  const cashOut = readAmount(b.cashOut);
  if (cashOut === null || cashOut < 0 || cashOut > MAX_AMOUNT) errors.cashOut = 'Enter what you left with in dollars.';

  const hours = readAmount(b.hours);
  if (hours === null || hours <= 0 || hours > 48) errors.hours = 'Enter hours played (more than 0, up to 48).';

  const notes = b.notes === undefined || b.notes === null ? '' : text(b.notes);
  if (notes === null || notes.length > 500) errors.notes = 'Notes can be up to 500 characters.';

  return {
    errors,
    value: {
      date,
      gameType,
      stakes,
      location,
      buyIn: round2(buyIn ?? 0),
      cashOut: round2(cashOut ?? 0),
      hours: round2(hours ?? 0),
      notes: notes ?? '',
    },
  };
}

// Builds the MongoDB filter for a user's session list from the query string.
// Text search is escaped, so characters like .* can't turn into a regex attack.
function buildFilter(userId, query) {
  const filter = { userId };
  const q = (name) => (typeof query[name] === 'string' ? query[name].trim() : '');

  // Dates that aren't real YYYY-MM-DD dates are ignored rather than matching nothing.
  const range = {};
  if (isRealDate(q('from'))) range.$gte = q('from');
  if (isRealDate(q('to'))) range.$lte = q('to');
  if (Object.keys(range).length) filter.date = range;
  if (q('gameType') === 'cash' || q('gameType') === 'tournament') filter.gameType = q('gameType');
  if (STAKES_RE.test(q('stakes'))) filter.stakes = q('stakes');

  const search = q('q').slice(0, 50);
  if (search) {
    const pattern = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filter.$or = [
      { location: { $regex: pattern, $options: 'i' } },
      { notes: { $regex: pattern, $options: 'i' } },
      { stakes: { $regex: pattern, $options: 'i' } },
    ];
  }
  return filter;
}

function publicSession(s) {
  return {
    id: String(s._id),
    date: s.date,
    gameType: s.gameType,
    stakes: s.stakes,
    location: s.location,
    buyIn: s.buyIn,
    cashOut: s.cashOut,
    profit: s.profit,
    hours: s.hours,
    notes: s.notes,
  };
}

async function findSessions(pokerSessions, userId, query = {}) {
  return pokerSessions
    .find(buildFilter(userId, query))
    .sort({ date: -1, createdAt: -1 })
    .limit(MAX_RESULTS)
    .toArray();
}

// ---------- Routes ----------

function createBankrollRouter({ users, pokerSessions, requireAuth, logInjection = () => {} }) {
  const router = express.Router();
  router.use(requireAuth);

  router.post('/sessions', async (req, res) => {
    const { errors, value } = validateSession(req.body);
    if (Object.keys(errors).length) {
      logInjection(req);
      return res.status(400).json({ error: 'Please fix the highlighted fields.', fields: errors });
    }
    const session = {
      userId: req.user._id,
      ...value,
      profit: round2(value.cashOut - value.buyIn),
      createdAt: new Date(),
    };
    const result = await pokerSessions.insertOne(session);
    session._id = result.insertedId;
    res.status(201).json({ session: publicSession(session) });
  });

  router.get('/sessions', async (req, res) => {
    const sessions = await findSessions(pokerSessions, req.user._id, req.query);
    res.json({ sessions: sessions.map(publicSession), count: sessions.length });
  });

  // Stats for the (optionally filtered) sessions. Risk of ruin and the bankroll
  // check use the user's current bankroll: their starting bankroll plus the
  // profit from ALL their sessions, whatever the filters.
  router.get('/stats', async (req, res) => {
    const filtered = await findSessions(pokerSessions, req.user._id, req.query);
    let bankroll = null;
    if (typeof req.user.bankrollStart === 'number') {
      const all = await findSessions(pokerSessions, req.user._id, {});
      bankroll = round2(req.user.bankrollStart + all.reduce((sum, s) => sum + s.profit, 0));
    }
    res.json({
      startingBankroll: typeof req.user.bankrollStart === 'number' ? req.user.bankrollStart : null,
      stats: computeStats(filtered, { bankroll }),
    });
  });

  // The bankroll you started tracking with (money set aside for poker).
  router.put('/settings', async (req, res) => {
    const amount = readAmount(req.body && req.body.startingBankroll);
    if (amount === null || amount > MAX_AMOUNT) {
      logInjection(req);
      return res.status(400).json({ error: 'Enter your starting bankroll in dollars.', fields: { startingBankroll: 'Enter an amount.' } });
    }
    await users.updateOne({ _id: req.user._id }, { $set: { bankrollStart: round2(amount) } });
    res.json({ startingBankroll: round2(amount) });
  });

  router.delete('/sessions/:id', async (req, res) => {
    if (!ObjectId.isValid(req.params.id) || !/^[0-9a-f]{24}$/i.test(req.params.id)) {
      return res.status(404).json({ error: 'Session not found.' });
    }
    // Matching on userId too means nobody can delete someone else's session.
    const result = await pokerSessions.deleteOne({ _id: new ObjectId(req.params.id), userId: req.user._id });
    if (!result.deletedCount) return res.status(404).json({ error: 'Session not found.' });
    res.json({ message: 'Session deleted.' });
  });

  return router;
}

module.exports = { createBankrollRouter, validateSession, buildFilter, findSessions, round2 };
