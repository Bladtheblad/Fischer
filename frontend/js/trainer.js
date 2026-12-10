// Fischer — Pascal Preflop Trainer. Talks to /api/trainer/* (nginx forwards it to the back end).
// The server deals the cards (via the Deck of Cards API) and scores every answer.

const $ = (id) => document.getElementById(id);
const RANKS = 'AKQJT98765432';
const SEAT_ORDER = ['UTG', 'HJ', 'CO', 'BTN', 'SB', 'BB'];
const SUIT_SYMBOL = { s: '♠', h: '♥', d: '♦', c: '♣' };
const SUIT_NAME = { s: 'spades', h: 'hearts', d: 'diamonds', c: 'clubs' };

let currentHandId = null;
let answered = true;
let busy = false;
let ranges = new Map(); // position key -> { name, rangePercent, hands: Set }

// ---------- API ----------

async function api(method, url, body) {
  try {
    const res = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401) {
      window.location.replace('login.html');
      return { ok: false, data: {} };
    }
    return { ok: res.ok, status: res.status, data: await res.json().catch(() => ({})) };
  } catch {
    return { ok: false, data: { error: "Can't reach the server. Check that the back-end VM is running." } };
  }
}

function message(text, type = 'error') {
  const box = $('trainer-message');
  box.textContent = text || '';
  box.classList.toggle('error', type === 'error');
  box.classList.toggle('show', Boolean(text));
}

// ---------- Drawing ----------

function renderSeats(positionKey) {
  const seats = $('seats');
  seats.replaceChildren();
  const mine = SEAT_ORDER.indexOf(positionKey);
  SEAT_ORDER.forEach((key, i) => {
    const seat = document.createElement('div');
    seat.className = 'seat' + (i < mine ? ' folded' : i === mine ? ' you' : '');
    const name = document.createElement('span');
    name.className = 'seat-name';
    name.textContent = key;
    const state = document.createElement('span');
    state.className = 'seat-state';
    state.textContent = i < mine ? 'Folded' : i === mine ? 'You' : 'Waiting';
    seat.append(name, state);
    seats.append(seat);
  });
}

function renderCards(cards) {
  const box = $('hole-cards');
  box.replaceChildren();
  for (const c of cards) {
    const card = document.createElement('div');
    card.className = 'playing-card big' + (c.suit === 'h' || c.suit === 'd' ? ' red' : '');
    const rank = c.rank === 'T' ? '10' : c.rank;
    card.setAttribute('aria-label', `${rank} of ${SUIT_NAME[c.suit]}`);
    const top = document.createElement('span');
    top.textContent = rank;
    const suit = document.createElement('span');
    suit.className = 'suit';
    suit.textContent = SUIT_SYMBOL[c.suit];
    card.append(top, suit);
    box.append(card);
  }
}

// 13 x 13 grid: pairs on the diagonal, suited above it, offsuit below.
function renderRangeGrid(positionKey, yourHand) {
  const grid = $('range-grid');
  grid.replaceChildren();
  const chart = positionKey ? ranges.get(positionKey) : null;
  for (let row = 0; row < 13; row++) {
    for (let col = 0; col < 13; col++) {
      const hand = row === col ? RANKS[row] + RANKS[col]
        : row < col ? RANKS[row] + RANKS[col] + 's'
        : RANKS[col] + RANKS[row] + 'o';
      const cell = document.createElement('div');
      cell.className = 'range-cell';
      if (chart) cell.classList.add(chart.hands.has(hand) ? 'in' : 'out');
      if (hand === yourHand) cell.classList.add('you');
      cell.textContent = hand.length === 3 ? hand.slice(0, 2) : hand;
      cell.title = hand;
      grid.append(cell);
    }
  }
}

function setDecisionEnabled(enabled) {
  $('raise-button').disabled = !enabled;
  $('fold-button').disabled = !enabled;
}

// ---------- Dealing and answering ----------

async function deal() {
  if (busy) return;
  busy = true;
  message('');
  $('feedback').hidden = true;
  setDecisionEnabled(false);
  const result = await api('POST', '/api/trainer/deal');
  busy = false;
  if (!result.ok) return message(result.data.error || 'Could not deal a hand.');

  const d = result.data;
  currentHandId = d.handId;
  answered = false;
  renderSeats(d.position.key);
  renderCards(d.cards);
  $('position-name').textContent = `${d.position.name} (${d.position.key})`;
  $('position-note').textContent = d.position.note;
  $('chart-position').textContent = d.position.name;
  $('chart-caption').textContent = 'Answer to see the chart for this position.';
  renderRangeGrid(null, null);
  $('deal-source').textContent = d.source === 'deckofcardsapi.com'
    ? 'Cards dealt by the Deck of Cards API (deckofcardsapi.com)'
    : 'Cards dealt locally: the Deck of Cards API could not be reached';
  setDecisionEnabled(true);
  $('raise-button').focus();
}

async function answer(action) {
  if (answered || busy || !currentHandId) return;
  busy = true;
  setDecisionEnabled(false);
  const result = await api('POST', '/api/trainer/answer', { handId: currentHandId, action });
  busy = false;
  if (!result.ok) {
    message(result.data.error || 'Could not score that answer.');
    return deal();
  }
  answered = true;

  const r = result.data;
  const verdict = $('verdict');
  verdict.textContent = r.correct ? 'Correct' : 'Not quite';
  verdict.className = 'verdict ' + (r.correct ? 'good' : 'bad');
  $('your-action').textContent = `You chose to ${r.action}. The chart says ${r.correctAction}.`;
  $('explanation').textContent = r.explanation;
  $('feedback').hidden = false;

  $('chart-caption').textContent = `Raise with the highlighted hands: the best ${r.position.rangePercent}% of starting hands.`;
  renderRangeGrid(r.position.key, r.hand);
  $('next-button').focus();
  loadStats();
}

// ---------- Progress ----------

async function loadStats() {
  const result = await api('GET', '/api/trainer/stats');
  if (!result.ok) return;
  const s = result.data.stats;
  $('t-accuracy').textContent = s.accuracy === null ? '–' : `${s.accuracy}%`;
  $('t-accuracy-sub').textContent = s.played ? `${s.correct} of ${s.played} correct` : 'Answer a hand to start';
  $('t-played').textContent = s.played;
  $('t-played-sub').textContent = s.played === 1 ? '1 hand' : `${s.played} hands`;
  $('t-streak').textContent = s.streak;
  $('t-recent').textContent = s.recentAccuracy === null ? '–' : `${s.recentAccuracy}%`;
  const tip = $('tip');
  tip.hidden = !s.tip;
  tip.textContent = s.tip || '';

  const body = $('position-table').querySelector('tbody');
  body.replaceChildren();
  for (const p of s.byPosition) {
    const row = document.createElement('tr');
    const cell = (text, cls) => {
      const td = document.createElement('td');
      td.textContent = text;
      if (cls) td.className = cls;
      row.append(td);
      return td;
    };
    cell(`${p.name} (${p.position})`);
    cell(String(p.played), 'num');
    cell(String(p.correct), 'num');
    const acc = cell('');
    const bar = document.createElement('div');
    bar.className = 'acc-bar';
    const fill = document.createElement('span');
    fill.style.width = `${p.accuracy || 0}%`;
    bar.append(fill);
    const label = document.createElement('span');
    label.className = 'acc-label';
    label.textContent = p.accuracy === null ? '–' : `${p.accuracy}%`;
    acc.append(bar, label);
    cell(String(p.tooLoose), 'num');
    cell(String(p.tooTight), 'num');
    body.append(row);
  }
}

// ---------- Start ----------

async function init() {
  const me = await api('GET', '/api/auth/me');
  if (!me.ok) return;
  $('nav-user').textContent = '@' + me.data.user.username;

  const r = await api('GET', '/api/trainer/ranges');
  if (r.ok) {
    ranges = new Map(r.data.positions.map((p) => [p.key, { ...p, hands: new Set(p.hands) }]));
  }
  $('trainer-page').hidden = false;
  renderRangeGrid(null, null);
  loadStats();
  deal();
}

$('raise-button').addEventListener('click', () => answer('raise'));
$('fold-button').addEventListener('click', () => answer('fold'));
$('next-button').addEventListener('click', deal);

// Keyboard shortcuts: R = raise, F = fold, N or Enter = next hand.
document.addEventListener('keydown', (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  const key = event.key.toLowerCase();
  if (!answered && key === 'r') answer('raise');
  else if (!answered && key === 'f') answer('fold');
  else if (answered && (key === 'n' || (key === 'enter' && document.activeElement === document.body))) deal();
});

$('logout-button').addEventListener('click', async () => {
  await api('POST', '/api/auth/logout');
  window.location.href = 'login.html';
});

init();
