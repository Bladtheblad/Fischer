// Preflop opening ranges for the Pascal Trainer.
//
// Scenario: 6-handed cash game, 100 big blinds deep, everyone before you has
// folded. Should you open-raise or fold? The answer depends on your position:
// the later you act, the fewer players are left behind you, so the more hands
// you can profitably raise.
//
// These are a simplified version of standard "raise first in" charts used by
// poker training sites. Real charts mix in some hands at partial frequencies;
// here every hand is a clear raise or fold, which makes them learnable.
//
// Range notation:  "55+" = 55, 66, ..., AA      "A2s+" = A2s, A3s, ..., AKs
//                  "KTo+" = KTo, KJo, KQo       "T9s"  = just T9 suited

const RANKS = 'AKQJT98765432'; // strongest first

const POSITIONS = [
  { key: 'UTG', name: 'Under the Gun', note: 'First to act: 5 players still to act behind you.',
    range: ['55+', 'A2s+', 'K9s+', 'Q9s+', 'J9s+', 'T9s', '98s', 'ATo+', 'KJo+'] },
  { key: 'HJ', name: 'Hijack', note: 'Second to act: 4 players behind you.',
    range: ['44+', 'A2s+', 'K8s+', 'Q9s+', 'J9s+', 'T8s+', '98s', '87s', 'A9o+', 'KTo+', 'QJo'] },
  { key: 'CO', name: 'Cutoff', note: 'Third to act: 3 players behind you.',
    range: ['22+', 'A2s+', 'K5s+', 'Q8s+', 'J8s+', 'T8s+', '97s+', '87s', '76s', '65s', 'A7o+', 'A5o', 'K9o+', 'QTo+', 'JTo'] },
  { key: 'BTN', name: 'Button', note: 'Last to act after the flop: only the blinds are behind you.',
    range: ['22+', 'A2s+', 'K2s+', 'Q4s+', 'J6s+', 'T6s+', '96s+', '85s+', '75s+', '64s+', '54s', 'A2o+', 'K8o+', 'Q9o+', 'J9o+', 'T9o', '98o'] },
  { key: 'SB', name: 'Small Blind', note: 'Only the big blind is left, but you act first on every later street.',
    range: ['22+', 'A2s+', 'K3s+', 'Q6s+', 'J7s+', 'T7s+', '97s+', '86s+', '75s+', '65s', '54s', 'A4o+', 'K9o+', 'Q9o+', 'J9o+', 'T9o'] },
];

const rankIndex = (r) => RANKS.indexOf(r);

// One token of range notation -> the hand classes it covers.
function expandToken(token) {
  const pair = /^([AKQJT2-9])\1(\+)?$/.exec(token);
  if (pair) {
    const start = rankIndex(pair[1]);
    const end = pair[2] ? 0 : start; // "+" goes up to AA
    const hands = [];
    for (let i = start; i >= end; i--) hands.push(RANKS[i] + RANKS[i]);
    return hands;
  }
  const other = /^([AKQJT2-9])([AKQJT2-9])([so])(\+)?$/.exec(token);
  if (other) {
    const [, high, low, kind, plus] = other;
    const hi = rankIndex(high);
    const lo = rankIndex(low);
    if (lo <= hi) throw new Error(`Bad range token ${token}: put the higher card first`);
    const hands = [];
    // "+" raises the kicker up to one below the high card: A2s+ = A2s ... AKs
    for (let k = lo; k >= (plus ? hi + 1 : lo); k--) hands.push(high + RANKS[k] + kind);
    return hands;
  }
  throw new Error(`Bad range token: ${token}`);
}

function expandRange(tokens) {
  return new Set(tokens.flatMap(expandToken));
}

// Two cards -> their hand class: "AA", "AKs" (suited) or "AKo" (offsuit).
function handClass(a, b) {
  const [high, low] = rankIndex(a.rank) <= rankIndex(b.rank) ? [a, b] : [b, a];
  if (high.rank === low.rank) return high.rank + low.rank;
  return high.rank + low.rank + (high.suit === low.suit ? 's' : 'o');
}

// How many of the 1,326 possible two-card combinations a hand class covers.
function combos(hand) {
  if (hand.length === 2) return 6; // pairs: 6 suit combinations
  return hand.endsWith('s') ? 4 : 12;
}

const TOTAL_COMBOS = 1326;

const CHARTS = new Map(
  POSITIONS.map((p) => {
    const hands = expandRange(p.range);
    const percent = ([...hands].reduce((sum, h) => sum + combos(h), 0) / TOTAL_COMBOS) * 100;
    return [p.key, { ...p, hands, percent: Math.round(percent * 10) / 10 }];
  })
);

function correctAction(positionKey, hand) {
  return CHARTS.get(positionKey).hands.has(hand) ? 'raise' : 'fold';
}

module.exports = { RANKS, POSITIONS, CHARTS, expandToken, expandRange, handClass, combos, correctAction, TOTAL_COMBOS };
