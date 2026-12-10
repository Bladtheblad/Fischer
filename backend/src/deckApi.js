// Deals cards using the public Deck of Cards API (https://deckofcardsapi.com):
// the project's external API lookup. The back end calls it over the internet
// through the back-end VM's outbound-only NAT adapter.
//
//   1. GET https://deckofcardsapi.com/api/deck/new/shuffle/?deck_count=1  -> a shuffled deck_id
//   2. GET https://deckofcardsapi.com/api/deck/<deck_id>/draw/?count=2    -> two cards
//
// One shuffled deck is reused until it runs low, then a fresh one is shuffled.
// If the API is slow or down, cards are dealt from a local shuffle instead (using
// Node's cryptographically secure random numbers), so the trainer keeps working.

const crypto = require('node:crypto');

const API_BASE = 'https://deckofcardsapi.com/api/deck';
const RANKS = 'AKQJT98765432';
const SUITS = 'shdc';

// The API spells cards out ("ACE", "10", "HEARTS"); the trainer uses short codes ("A", "T", "h").
const RANK_FROM_API = { ACE: 'A', KING: 'K', QUEEN: 'Q', JACK: 'J', 10: 'T', 9: '9', 8: '8', 7: '7', 6: '6', 5: '5', 4: '4', 3: '3', 2: '2' };
const SUIT_FROM_API = { SPADES: 's', HEARTS: 'h', DIAMONDS: 'd', CLUBS: 'c' };

function parseApiCard(card) {
  const rank = card && RANK_FROM_API[card.value];
  const suit = card && SUIT_FROM_API[card.suit];
  if (!rank || !suit) throw new Error(`Unexpected card from the API: ${JSON.stringify(card)}`);
  return { rank, suit };
}

// Two different cards from a fresh local 52-card deck.
function localDeal() {
  const first = crypto.randomInt(52);
  let second = crypto.randomInt(51);
  if (second >= first) second += 1;
  const card = (i) => ({ rank: RANKS[Math.floor(i / 4)], suit: SUITS[i % 4] });
  return [card(first), card(second)];
}

function createDealer({ fetchImpl = globalThis.fetch, timeoutMs = 3000, onFallback = () => {}, logEveryMs = 5 * 60 * 1000 } = {}) {
  let deckId = null;
  let remaining = 0;
  let lastFallbackLog = 0;

  async function getJson(url) {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs), headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
    return res.json();
  }

  async function dealFromApi() {
    if (!deckId || remaining < 2) {
      const deck = await getJson(`${API_BASE}/new/shuffle/?deck_count=1`);
      if (!deck.success || typeof deck.deck_id !== 'string' || !/^[a-z0-9]{1,40}$/i.test(deck.deck_id)) {
        throw new Error('The API did not return a deck');
      }
      deckId = deck.deck_id;
      remaining = deck.remaining;
    }
    const draw = await getJson(`${API_BASE}/${deckId}/draw/?count=2`);
    if (!draw.success || !Array.isArray(draw.cards) || draw.cards.length !== 2) {
      throw new Error(draw.error || 'The API did not deal two cards');
    }
    remaining = draw.remaining;
    return draw.cards.map(parseApiCard);
  }

  // Returns { cards: [{rank, suit}, {rank, suit}], source }.
  return async function dealTwo() {
    try {
      return { cards: await dealFromApi(), source: 'deckofcardsapi.com' };
    } catch (err) {
      deckId = null; // start a fresh deck next time
      if (Date.now() - lastFallbackLog >= logEveryMs) {
        lastFallbackLog = Date.now();
        onFallback(err); // logged at most once every 5 minutes, so an outage doesn't flood the log
      }
      return { cards: localDeal(), source: 'local' };
    }
  };
}

module.exports = { createDealer, parseApiCard, localDeal, API_BASE };
