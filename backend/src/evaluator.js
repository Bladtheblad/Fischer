// Poker hand evaluator: finds the best 5-card hand among 5, 6 or 7 cards and
// gives it a score. A higher score always means a better hand, and equal scores
// mean a tie, so comparing hands is just comparing numbers.
//
// Written from scratch for Fischer (no library). It works by counting, not by
// trying all 21 five-card combinations of 7 cards:
//   - count how many of each rank there are (pairs, trips, quads)
//   - keep a bitmask of ranks per suit (flushes) and overall (straights)
//
// Score = category × 16^5 + up to five tie-break ranks, each one "digit" in base 16.
//   Example: a pair of kings with A-9-4 kickers = 1×16^5 + 13×16^4 + 14×16^3 + 9×16^2 + 4×16

const CATEGORIES = [
  'High card', 'Pair', 'Two pair', 'Three of a kind', 'Straight',
  'Flush', 'Full house', 'Four of a kind', 'Straight flush',
];

const RANK_VALUE = { 2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7, 8: 8, 9: 9, T: 10, J: 11, Q: 12, K: 13, A: 14 };
const SUIT_INDEX = { s: 0, h: 1, d: 2, c: 3 };

// The highest straight in a bitmask of ranks (bit r set = rank r present), or 0.
// The ace also counts as a 1 so A-2-3-4-5 (the "wheel") is a 5-high straight.
function straightHigh(mask) {
  const m = mask & (1 << 14) ? mask | (1 << 1) : mask;
  for (let high = 14; high >= 5; high--) {
    const run = 0b11111 << (high - 4);
    if ((m & run) === run) return high;
  }
  return 0;
}

// Ranks present in a mask, highest first.
function ranksIn(mask) {
  const out = [];
  for (let r = 14; r >= 2; r--) if (mask & (1 << r)) out.push(r);
  return out;
}

function score(category, tiebreaks) {
  let s = category;
  for (let i = 0; i < 5; i++) s = s * 16 + (tiebreaks[i] || 0);
  return s;
}

// cards: [{ rank: 'A', suit: 's' }, ...] — 5 to 7 cards.
// Returns { score, category, name }.
function evaluate(cards) {
  const counts = new Array(15).fill(0);
  const suitMasks = [0, 0, 0, 0];
  const suitCounts = [0, 0, 0, 0];
  let rankMask = 0;

  for (const card of cards) {
    const r = RANK_VALUE[card.rank];
    const s = SUIT_INDEX[card.suit];
    counts[r] += 1;
    suitMasks[s] |= 1 << r;
    suitCounts[s] += 1;
    rankMask |= 1 << r;
  }

  // Flushes and straight flushes
  const flushSuit = suitCounts.findIndex((n) => n >= 5);
  if (flushSuit !== -1) {
    const sf = straightHigh(suitMasks[flushSuit]);
    if (sf) return result(8, [sf]);
  }

  // Group ranks by how many times they appear, highest rank first.
  const quads = [];
  const trips = [];
  const pairs = [];
  const singles = [];
  for (let r = 14; r >= 2; r--) {
    if (counts[r] === 4) quads.push(r);
    else if (counts[r] === 3) trips.push(r);
    else if (counts[r] === 2) pairs.push(r);
    else if (counts[r] === 1) singles.push(r);
  }

  if (quads.length) {
    const kicker = Math.max(...[...trips, ...pairs, ...singles, ...quads.slice(1)], 0);
    return result(7, [quads[0], kicker]);
  }
  if (trips.length && (trips.length > 1 || pairs.length)) {
    // Full house: best trips, then the best other pair (a second set of trips counts as a pair).
    const pairPart = Math.max(trips[1] || 0, pairs[0] || 0);
    return result(6, [trips[0], pairPart]);
  }
  if (flushSuit !== -1) {
    return result(5, ranksIn(suitMasks[flushSuit]).slice(0, 5));
  }
  const straight = straightHigh(rankMask);
  if (straight) return result(4, [straight]);
  if (trips.length) {
    return result(3, [trips[0], ...singles.slice(0, 2)]);
  }
  if (pairs.length >= 2) {
    // With three pairs, the third pair's rank can be the kicker.
    const kicker = Math.max(pairs[2] || 0, singles[0] || 0);
    return result(2, [pairs[0], pairs[1], kicker]);
  }
  if (pairs.length === 1) {
    return result(1, [pairs[0], ...singles.slice(0, 3)]);
  }
  return result(0, singles.slice(0, 5));
}

function result(category, tiebreaks) {
  return { score: score(category, tiebreaks), category, name: CATEGORIES[category] };
}

module.exports = { evaluate, straightHigh, CATEGORIES, RANK_VALUE, SUIT_INDEX };
