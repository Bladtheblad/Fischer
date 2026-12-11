// Equity calculator: how often each hand wins (or ties) by the river.
//
// Two methods, picked automatically:
//   - EXACT: when the board already has 3–5 cards, there are few enough ways to
//     finish it (at most 990 on the flop: 45 unseen cards, choose 2) to try every one.
//   - MONTE CARLO: before the flop there are 1.7 million possible boards, so we
//     deal a large random sample (10,000 by default) and count the results. The
//     answer has a small margin of error: 95% of the time the true equity is
//     within ±1.96 · sqrt(p(1−p)/N) of the estimate.
//
// Equity counts ties fairly: if 2 players tie for the pot, each gets half a win.

const { evaluate } = require('./evaluator');

const RANKS = 'AKQJT98765432';
const SUITS = 'shdc';
const MAX_PLAYERS = 6;
const DEFAULT_ITERATIONS = 10000;
const MAX_ITERATIONS = 50000;

// "As", "td", "10h" -> { rank: 'A', suit: 's' }. Returns null for anything else.
function parseCard(text) {
  if (typeof text !== 'string') return null;
  const m = /^(10|[2-9TJQKA])([shdc])$/i.exec(text.trim());
  if (!m) return null;
  const rank = m[1] === '10' ? 'T' : m[1].toUpperCase();
  return { rank, suit: m[2].toLowerCase() };
}

const code = (c) => c.rank + c.suit;

function fullDeck() {
  const deck = [];
  for (const r of RANKS) for (const s of SUITS) deck.push({ rank: r, suit: s });
  return deck;
}

// Checks the request; returns { error } or { hands, board, iterations }.
function readEquityRequest(body) {
  const b = body && typeof body === 'object' ? body : {};
  if (!Array.isArray(b.hands) || b.hands.length < 2 || b.hands.length > MAX_PLAYERS) {
    return { error: `Enter 2 to ${MAX_PLAYERS} hands.` };
  }
  const hands = [];
  for (const [i, h] of b.hands.entries()) {
    if (!Array.isArray(h) || h.length !== 2) return { error: `Player ${i + 1} needs exactly 2 cards.` };
    const parsed = h.map(parseCard);
    if (parsed.includes(null)) return { error: `Player ${i + 1} has a card that isn't valid.` };
    hands.push(parsed);
  }

  const boardInput = b.board === undefined ? [] : b.board;
  if (!Array.isArray(boardInput) || ![0, 3, 4, 5].includes(boardInput.length)) {
    return { error: 'The board must have 0, 3, 4 or 5 cards (preflop, flop, turn or river).' };
  }
  const board = boardInput.map(parseCard);
  if (board.includes(null)) return { error: 'The board has a card that isn\'t valid.' };

  const seen = new Set();
  for (const c of [...hands.flat(), ...board]) {
    if (seen.has(code(c))) return { error: `The ${code(c)} is used twice.` };
    seen.add(code(c));
  }

  let iterations = DEFAULT_ITERATIONS;
  if (b.iterations !== undefined) {
    const n = Number(b.iterations);
    if (!Number.isInteger(n) || n < 1000 || n > MAX_ITERATIONS) {
      return { error: `Simulations must be a whole number from 1,000 to ${MAX_ITERATIONS.toLocaleString('en-US')}.` };
    }
    iterations = n;
  }
  return { hands, board, iterations };
}

// Every way to choose k cards from `cards` (used for the exact method).
function* combinations(cards, k, start = 0, picked = []) {
  if (picked.length === k) {
    yield picked;
    return;
  }
  for (let i = start; i <= cards.length - (k - picked.length); i++) {
    picked.push(cards[i]);
    yield* combinations(cards, k, i + 1, picked);
    picked.pop();
  }
}

function calculateEquity({ hands, board = [], iterations = DEFAULT_ITERATIONS, random = Math.random }) {
  const used = new Set([...hands.flat(), ...board].map(code));
  const deck = fullDeck().filter((c) => !used.has(code(c)));
  const missing = 5 - board.length;
  const n = hands.length;

  const share = new Array(n).fill(0); // equity points
  const wins = new Array(n).fill(0); // outright wins
  const ties = new Array(n).fill(0); // split pots
  const scores = new Array(n);
  let boards = 0;

  // Scores one complete board and hands out the pot.
  function showdown(fullBoard) {
    let best = -1;
    for (let p = 0; p < n; p++) {
      scores[p] = evaluate([...hands[p], ...fullBoard]).score;
      if (scores[p] > best) best = scores[p];
    }
    let winners = 0;
    for (let p = 0; p < n; p++) if (scores[p] === best) winners += 1;
    for (let p = 0; p < n; p++) {
      if (scores[p] !== best) continue;
      share[p] += 1 / winners;
      if (winners === 1) wins[p] += 1;
      else ties[p] += 1;
    }
    boards += 1;
  }

  const exact = missing <= 2; // flop, turn or river: few enough boards to try them all
  if (exact) {
    for (const extra of combinations(deck, missing)) showdown([...board, ...extra]);
  } else {
    const d = [...deck];
    for (let i = 0; i < iterations; i++) {
      // Partial Fisher–Yates shuffle: only the cards we need are shuffled to the front.
      for (let j = 0; j < missing; j++) {
        const k = j + Math.floor(random() * (d.length - j));
        const tmp = d[j];
        d[j] = d[k];
        d[k] = tmp;
      }
      showdown([...board, ...d.slice(0, missing)]);
    }
  }

  const pct = (x) => Math.round((x / boards) * 10000) / 100;
  return {
    method: exact ? 'exact' : 'monte-carlo',
    boards,
    players: hands.map((hand, p) => {
      const equity = share[p] / boards;
      const margin = exact ? 0 : 1.96 * Math.sqrt((equity * (1 - equity)) / boards);
      return {
        hand: hand.map(code),
        equity: pct(share[p]),
        win: pct(wins[p]),
        tie: pct(ties[p]),
        margin: Math.round(margin * 10000) / 100, // ± percentage points (0 when exact)
        madeHand: board.length >= 3 ? evaluate([...hand, ...board]).name : null,
      };
    }),
  };
}

module.exports = { calculateEquity, readEquityRequest, parseCard, combinations, MAX_PLAYERS, MAX_ITERATIONS };
