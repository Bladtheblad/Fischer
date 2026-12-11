// Tests for the hand evaluator. Run with: npm test

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { evaluate, CATEGORIES } = require('../src/evaluator');

// "As Kd Th" -> card objects
const cards = (text) => text.trim().split(/\s+/).map((c) => ({ rank: c[0], suit: c[1] }));
const ev = (text) => evaluate(cards(text));
const beats = (a, b) => assert.ok(ev(a).score > ev(b).score, `${a} should beat ${b}`);
const ties = (a, b) => assert.equal(ev(a).score, ev(b).score, `${a} should tie ${b}`);

test('every category is recognized', () => {
  const expect = (hand, name) => assert.equal(ev(hand).name, name, hand);
  expect('As Ks Qs Js Ts', 'Straight flush');
  expect('9c 9d 9h 9s 2c', 'Four of a kind');
  expect('Kc Kd Kh 4s 4c', 'Full house');
  expect('Ah 9h 7h 4h 2h', 'Flush');
  expect('9c Td Jh Qs Kc', 'Straight');
  expect('7c 7d 7h Ks 2c', 'Three of a kind');
  expect('Jc Jd 4h 4s Ac', 'Two pair');
  expect('Tc Td 8h 4s 2c', 'Pair');
  expect('Ac Jd 8h 4s 2c', 'High card');
});

test('categories rank in the right order', () => {
  const order = [
    'Ac Jd 8h 4s 2c', 'Tc Td 8h 4s 2c', 'Jc Jd 4h 4s Ac', '7c 7d 7h Ks 2c', '9c Td Jh Qs Kc',
    'Ah 9h 7h 4h 2h', 'Kc Kd Kh 4s 4c', '9c 9d 9h 9s 2c', '5s 6s 7s 8s 9s',
  ];
  for (let i = 1; i < order.length; i++) beats(order[i], order[i - 1]);
});

test('the wheel (A-2-3-4-5) is the lowest straight, and Broadway the highest', () => {
  assert.equal(ev('Ac 2d 3h 4s 5c').name, 'Straight');
  beats('2c 3d 4h 5s 6c', 'Ac 2d 3h 4s 5c');
  beats('Tc Jd Qh Ks Ac', '9c Td Jh Qs Kc');
  assert.equal(ev('Ah 2h 3h 4h 5h').name, 'Straight flush', 'steel wheel');
  assert.equal(ev('Qc Kd Ah 2s 3c').name, 'High card', 'straights do not wrap around');
});

test('kickers and tie-breaks', () => {
  beats('Ac Ad Kh 4s 2c', 'Ac Ad Qh 4s 2c'); // pair of aces, K kicker beats Q
  beats('Kc Kd 2h 2s 3c', 'Qc Qd Jh Js Ac'); // higher top pair wins two pair
  beats('Ah Kh 7h 4h 2h', 'Ah Qh Jh Th 8h'); // flush: second card decides
  beats('Ac Ad Ah 2s 2c', 'Kc Kd Kh As Ac'); // full house: trips rank first
  ties('Ac Kd Qh Js 9c', 'Ad Kc Qs Jh 9d'); // same ranks, different suits
});

test('7 cards: the best 5 are used', () => {
  // Straight on the board (8-Q): one player makes a flush, the other a higher straight
  beats('As 2s 8s 9d Th Js Qs', 'Ac Kd 8s 9d Th Js Qs');
  beats('Ac Kd 8s 9d Th Js Qs', '2c 3d 8s 9d Th Js Qs'); // K-high straight beats the board's Q-high
  ties('2c 3d 8s 9d Th Js Qs', '4c 5d 8s 9d Th Js Qs'); // both play the board
  // Three pairs: only two count, and the third pair's rank can be the kicker (AAKK + Q)
  ties('Ac Ad Kc Kd Qc Qd 2h', 'Ah As Kh Ks Qh Qs 2c');
  assert.equal(ev('Ac Ad Kc Kd Qc Qd 2h').name, 'Two pair');
  // Two sets of trips make a full house
  assert.equal(ev('9c 9d 9h 5s 5c 5d Ac').name, 'Full house');
  beats('9c 9d 9h 5s 5c 5d Ac', '9c 9d 9h 4s 4c 2d Ac');
  // Quads on board: the best kicker in the 7 cards plays
  beats('7c 7d 7h 7s 2c Ad 3h', '7c 7d 7h 7s 2c Kd 3h');
  // The board plays: both players tie
  ties('Ac Kc Qc Jc Tc 2d 3h', 'Ac Kc Qc Jc Tc 4s 5s');
});

test('all 2,598,960 five-card hands fall into the known category counts', () => {
  const deck = [];
  for (const r of 'AKQJT98765432') for (const s of 'shdc') deck.push({ rank: r, suit: s });
  const tally = new Array(9).fill(0);
  const hand = new Array(5);
  for (let a = 0; a < 52; a++) {
    hand[0] = deck[a];
    for (let b = a + 1; b < 52; b++) {
      hand[1] = deck[b];
      for (let c = b + 1; c < 52; c++) {
        hand[2] = deck[c];
        for (let d = c + 1; d < 52; d++) {
          hand[3] = deck[d];
          for (let e = d + 1; e < 52; e++) {
            hand[4] = deck[e];
            tally[evaluate(hand).category] += 1;
          }
        }
      }
    }
  }
  // Standard poker probabilities (straight flush count includes the 4 royal flushes).
  const known = [1302540, 1098240, 123552, 54912, 10200, 5108, 3744, 624, 40];
  CATEGORIES.forEach((name, i) => assert.equal(tally[i], known[i], name));
});

// ---------- Cross-check against a slow, simple reference evaluator ----------

// Reference: tries all 21 five-card combinations and ranks each one the obvious way.
function reference5(hand) {
  const values = hand.map((c) => 'xx23456789TJQKA'.indexOf(c.rank)).sort((a, b) => b - a);
  const flush = hand.every((c) => c.suit === hand[0].suit);
  const unique = [...new Set(values)];
  let straight = 0;
  if (unique.length === 5 && values[0] - values[4] === 4) straight = values[0];
  if (unique.join() === '14,5,4,3,2') straight = 5;
  const groups = unique
    .map((v) => [values.filter((x) => x === v).length, v])
    .sort((a, b) => b[0] - a[0] || b[1] - a[1]);
  const shape = groups.map((g) => g[0]).join('');
  const byGroup = groups.map((g) => g[1]);
  if (straight && flush) return [8, straight];
  if (shape === '41') return [7, ...byGroup];
  if (shape === '32') return [6, ...byGroup];
  if (flush) return [5, ...values];
  if (straight) return [4, straight];
  if (shape === '311') return [3, ...byGroup];
  if (shape === '221') return [2, ...byGroup];
  if (shape === '2111') return [1, ...byGroup];
  return [0, ...values];
}

function compareTuples(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0) ? 1 : -1;
  }
  return 0;
}

function referenceBest7(seven) {
  let best = null;
  for (let skip1 = 0; skip1 < 7; skip1++) {
    for (let skip2 = skip1 + 1; skip2 < 7; skip2++) {
      const t = reference5(seven.filter((_, i) => i !== skip1 && i !== skip2));
      if (!best || compareTuples(t, best) > 0) best = t;
    }
  }
  return best;
}

// Small seeded random generator, so the test is the same every run.
function seeded(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('5,000 random 7-card showdowns agree with the reference evaluator', () => {
  const rand = seeded(1654); // Pascal's year of the probability letters with Fermat
  const deck = [];
  for (const r of 'AKQJT98765432') for (const s of 'shdc') deck.push({ rank: r, suit: s });
  for (let i = 0; i < 5000; i++) {
    const d = [...deck];
    for (let j = 0; j < 9; j++) {
      const k = j + Math.floor(rand() * (52 - j));
      [d[j], d[k]] = [d[k], d[j]];
    }
    const board = d.slice(4, 9);
    const p1 = [d[0], d[1], ...board];
    const p2 = [d[2], d[3], ...board];
    const fast = Math.sign(evaluate(p1).score - evaluate(p2).score);
    const slow = compareTuples(referenceBest7(p1), referenceBest7(p2));
    assert.equal(fast, slow, `disagreement on ${JSON.stringify([p1, p2])}`);
    assert.equal(evaluate(p1).category, referenceBest7(p1)[0]);
  }
});
