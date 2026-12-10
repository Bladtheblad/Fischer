// Tests for the Deck of Cards API client. The real API isn't called here: a fake
// `fetch` returns responses in the API's documented format. Run with: npm test

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createDealer, parseApiCard, localDeal, API_BASE } = require('../src/deckApi');

const json = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

// A fake API: shuffles hand out deck "abc123" with 52 cards; draws return fixed cards.
function fakeApi({ drawCards = [{ value: 'ACE', suit: 'SPADES' }, { value: '10', suit: 'HEARTS' }] } = {}) {
  const calls = [];
  let remaining = 52;
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.endsWith('/new/shuffle/?deck_count=1')) {
      remaining = 52;
      return json({ success: true, deck_id: 'abc123', shuffled: true, remaining });
    }
    if (url.includes('/abc123/draw/?count=2')) {
      remaining -= 2;
      return json({ success: true, deck_id: 'abc123', cards: drawCards, remaining });
    }
    return json({ success: false, error: 'not found' }, 404);
  };
  return { fetchImpl, calls };
}

test('API cards are converted to short codes, including 10 → T', () => {
  assert.deepEqual(parseApiCard({ value: 'ACE', suit: 'SPADES' }), { rank: 'A', suit: 's' });
  assert.deepEqual(parseApiCard({ value: '10', suit: 'HEARTS' }), { rank: 'T', suit: 'h' });
  assert.deepEqual(parseApiCard({ value: 'QUEEN', suit: 'DIAMONDS' }), { rank: 'Q', suit: 'd' });
  assert.deepEqual(parseApiCard({ value: '2', suit: 'CLUBS' }), { rank: '2', suit: 'c' });
  assert.throws(() => parseApiCard({ value: 'JOKER', suit: 'SPADES' }));
});

test('deals two cards from the API: shuffle once, then draw from the same deck', async () => {
  const api = fakeApi();
  const deal = createDealer({ fetchImpl: api.fetchImpl });
  const first = await deal();
  assert.equal(first.source, 'deckofcardsapi.com');
  assert.deepEqual(first.cards, [{ rank: 'A', suit: 's' }, { rank: 'T', suit: 'h' }]);
  await deal();
  assert.deepEqual(api.calls, [
    `${API_BASE}/new/shuffle/?deck_count=1`,
    `${API_BASE}/abc123/draw/?count=2`,
    `${API_BASE}/abc123/draw/?count=2`,
  ]);
});

test('a fresh deck is shuffled when the current one runs out', async () => {
  const api = fakeApi();
  const deal = createDealer({ fetchImpl: api.fetchImpl });
  for (let i = 0; i < 27; i++) await deal(); // 26 deals use up 52 cards
  assert.equal(api.calls.filter((u) => u.includes('/new/shuffle/')).length, 2);
});

test('falls back to a local shuffle when the API is down, and logs it once', async () => {
  const errors = [];
  const deal = createDealer({
    fetchImpl: async () => { throw new Error('getaddrinfo ENOTFOUND deckofcardsapi.com'); },
    onFallback: (err) => errors.push(err.message),
  });
  const a = await deal();
  const b = await deal();
  assert.equal(a.source, 'local');
  assert.equal(b.source, 'local');
  assert.equal(a.cards.length, 2);
  assert.equal(errors.length, 1, 'an outage is logged once, not on every deal');
});

test('falls back when the API returns an error or nonsense', async () => {
  const broken = createDealer({ fetchImpl: async () => json({ success: false }, 500) });
  assert.equal((await broken()).source, 'local');
  const weird = createDealer({ fetchImpl: fakeApi({ drawCards: [{ value: 'JOKER', suit: 'X' }, {}] }).fetchImpl });
  assert.equal((await weird()).source, 'local');
});

test('local deals are two different, valid cards', () => {
  for (let i = 0; i < 500; i++) {
    const [a, b] = localDeal();
    assert.match(a.rank + a.suit, /^[AKQJT2-9][shdc]$/);
    assert.match(b.rank + b.suit, /^[AKQJT2-9][shdc]$/);
    assert.notEqual(a.rank + a.suit, b.rank + b.suit);
  }
});
