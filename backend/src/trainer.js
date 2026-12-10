// Pascal Preflop Trainer API. Every route needs a login.
//
//   POST /api/trainer/deal     deals two cards (Deck of Cards API) and a position
//   POST /api/trainer/answer   { handId, action: "raise" | "fold" } -> scored on the server
//   GET  /api/trainer/stats    accuracy overall and by position, streak, coaching tip
//   GET  /api/trainer/ranges   the opening chart for every position
//
// The correct answer is stored with the dealt hand and only revealed after the
// user answers, so the page can't "peek". Answers are scored on the server.

const express = require('express');
const { ObjectId } = require('mongodb');
const { POSITIONS, CHARTS, handClass, correctAction } = require('./ranges');

const ACTIONS = new Set(['raise', 'fold']);

function positionInfo(key) {
  const chart = CHARTS.get(key);
  return { key, name: chart.name, note: chart.note, rangePercent: chart.percent };
}

function explain(hand, key, action) {
  const { name, percent } = CHARTS.get(key);
  return action === 'raise'
    ? `${hand} is in the ${name} opening range (the best ${percent}% of hands), so raise.`
    : `${hand} is outside the ${name} opening range (the best ${percent}% of hands), so fold.`;
}

function computeTrainerStats(answered) {
  // `answered` is newest first.
  const played = answered.length;
  const correct = answered.filter((h) => h.correct).length;
  const accuracy = (c, n) => (n ? Math.round((c / n) * 1000) / 10 : null);

  let streak = 0;
  for (const h of answered) {
    if (!h.correct) break;
    streak += 1;
  }
  const recent = answered.slice(0, 20);

  const byPosition = POSITIONS.map(({ key, name }) => {
    const hands = answered.filter((h) => h.position === key);
    const right = hands.filter((h) => h.correct).length;
    return {
      position: key,
      name,
      played: hands.length,
      correct: right,
      accuracy: accuracy(right, hands.length),
      // Which way the mistakes lean: raising hands you should fold, or folding hands you should raise.
      tooLoose: hands.filter((h) => !h.correct && h.action === 'raise').length,
      tooTight: hands.filter((h) => !h.correct && h.action === 'fold').length,
    };
  });

  // Coaching tip: the weakest position with at least 5 hands played.
  let tip = null;
  const candidates = byPosition.filter((p) => p.played >= 5).sort((a, b) => a.accuracy - b.accuracy);
  if (candidates.length && candidates[0].accuracy < 100) {
    const p = candidates[0];
    const lean =
      p.tooTight > p.tooLoose ? 'You fold too many hands there: try opening wider.'
      : p.tooLoose > p.tooTight ? 'You raise too many hands there: tighten up.'
      : 'Your mistakes there go both ways.';
    tip = `Your weakest spot is the ${p.name} (${p.accuracy}% correct). ${lean}`;
  } else if (played > 0 && played < 5) {
    tip = 'Play at least 5 hands from a position to get a tip for it.';
  }

  return {
    played,
    correct,
    accuracy: accuracy(correct, played),
    streak,
    recentAccuracy: accuracy(recent.filter((h) => h.correct).length, recent.length),
    recentCount: recent.length,
    byPosition,
    tip,
  };
}

function createTrainerRouter({ trainerHands, requireAuth, dealCards, randomPosition }) {
  const router = express.Router();
  router.use(requireAuth);

  const pickPosition = randomPosition || (() => POSITIONS[Math.floor(Math.random() * POSITIONS.length)].key);

  router.post('/deal', async (req, res) => {
    const { cards, source } = await dealCards();
    const position = pickPosition();
    const hand = handClass(cards[0], cards[1]);

    // Only one open (unanswered) hand per user at a time.
    await trainerHands.deleteMany({ userId: req.user._id, answered: false });
    const record = {
      userId: req.user._id,
      cards,
      hand,
      position,
      correctAction: correctAction(position, hand),
      answered: false,
      source,
      createdAt: new Date(),
    };
    const result = await trainerHands.insertOne(record);

    res.json({ handId: String(result.insertedId), cards, position: positionInfo(position), source });
  });

  router.post('/answer', async (req, res) => {
    const handId = req.body && req.body.handId;
    const action = req.body && req.body.action;
    if (typeof handId !== 'string' || !/^[0-9a-f]{24}$/i.test(handId) || typeof action !== 'string' || !ACTIONS.has(action)) {
      return res.status(400).json({ error: 'Choose raise or fold for the current hand.' });
    }

    const filter = { _id: new ObjectId(handId), userId: req.user._id, answered: false };
    const record = await trainerHands.findOne(filter);
    if (!record) return res.status(404).json({ error: 'That hand is no longer open. Deal a new one.' });

    const correct = action === record.correctAction;
    await trainerHands.updateOne(filter, { $set: { answered: true, action, correct, answeredAt: new Date() } });

    res.json({
      correct,
      action,
      correctAction: record.correctAction,
      hand: record.hand,
      position: positionInfo(record.position),
      explanation: explain(record.hand, record.position, record.correctAction),
    });
  });

  router.get('/stats', async (req, res) => {
    const answered = await trainerHands
      .find({ userId: req.user._id, answered: true })
      .sort({ createdAt: -1 })
      .limit(5000)
      .toArray();
    res.json({ stats: computeTrainerStats(answered) });
  });

  router.get('/ranges', (req, res) => {
    res.json({
      chart: 'Simplified 6-max opening ranges, 100 big blinds, everyone folded to you',
      positions: POSITIONS.map(({ key }) => ({ ...positionInfo(key), hands: [...CHARTS.get(key).hands] })),
    });
  });

  return router;
}

module.exports = { createTrainerRouter, computeTrainerStats, explain };
